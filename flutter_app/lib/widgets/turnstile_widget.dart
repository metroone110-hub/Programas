import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../services/api_client.dart';
import '../theme/app_theme.dart';

/// Widget Cloudflare Turnstile natif pour Flutter s'appuyant sur WebView
/// hébergé sur https://programas-upgc.metroone110.workers.dev/api/security/turnstile-widget
/// avec repli automatique PoW HMAC si Cloudflare JS est bloqué par le réseau.
class CloudflareTurnstileWidget extends StatefulWidget {
  final ApiClient api;
  final String action;
  final int resetNonce;
  final ValueChanged<String?> onTokenChanged;

  const CloudflareTurnstileWidget({
    super.key,
    required this.api,
    this.action = 'login',
    this.resetNonce = 0,
    required this.onTokenChanged,
  });

  @override
  State<CloudflareTurnstileWidget> createState() => _CloudflareTurnstileWidgetState();
}

enum _TurnstileStatus {
  loading,
  ready,
  verified,
  expired,
  fallbackPrompt,
  fallbackChecking,
  fallbackVerified,
}

class _CloudflareTurnstileWidgetState extends State<CloudflareTurnstileWidget> {
  late final WebViewController _controller;
  _TurnstileStatus _status = _TurnstileStatus.loading;
  double _webHeight = 76;
  String? _errorMsg;
  bool _initialized = false;
  bool _lastDark = false;
  Timer? _loadWatchdog;

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(Colors.transparent)
      ..addJavaScriptChannel(
        'TurnstileBridge',
        onMessageReceived: (JavaScriptMessage msg) {
          _handleJsMessage(msg.message);
        },
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onWebResourceError: (WebResourceError error) {
            if (error.isForMainFrame ?? true) {
              _activateFallback('Réseau lent ou bloqué — touchez pour valider');
            }
          },
        ),
      );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final isDark = Theme.of(context).brightness == Brightness.dark;
    if (!_initialized) {
      _initialized = true;
      _lastDark = isDark;
      _loadWidget(isDark);
    } else if (_lastDark != isDark) {
      _lastDark = isDark;
      _loadWidget(isDark);
    }
  }

  @override
  void didUpdateWidget(covariant CloudflareTurnstileWidget oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.resetNonce != widget.resetNonce || oldWidget.action != widget.action) {
      _loadWidget(_lastDark);
    }
  }

  @override
  void dispose() {
    _loadWatchdog?.cancel();
    super.dispose();
  }

  void _loadWidget(bool isDark) {
    _loadWatchdog?.cancel();
    widget.onTokenChanged(null);
    if (mounted) {
      setState(() {
        _status = _TurnstileStatus.loading;
        _errorMsg = null;
      });
    }
    final uri = Uri.parse(
      '${ApiClient.baseUrl}/api/security/turnstile-widget'
      '?action=${Uri.encodeComponent(widget.action)}'
      '&theme=${isDark ? 'dark' : 'light'}'
      '&t=${DateTime.now().millisecondsSinceEpoch}',
    );
    _controller.loadRequest(uri);
    _loadWatchdog = Timer(const Duration(seconds: 9), () {
      if (!mounted) return;
      if (_status == _TurnstileStatus.loading) {
        _activateFallback('Vérification locale prête (réseau mobile lent)');
      }
    });
  }

  void _handleJsMessage(String raw) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return;
      final type = decoded['type']?.toString() ?? '';
      if (!mounted) return;

      if (type == 'resize') {
        final h = (decoded['height'] as num?)?.toDouble();
        if (h != null && h >= 64 && h <= 180) {
          setState(() => _webHeight = h);
        }
        return;
      }

      if (type == 'ready') {
        _loadWatchdog?.cancel();
        if (_status == _TurnstileStatus.loading) {
          setState(() => _status = _TurnstileStatus.ready);
        }
        return;
      }

      if (type == 'token') {
        _loadWatchdog?.cancel();
        final tok = decoded['token']?.toString().trim();
        if (tok != null && tok.isNotEmpty) {
          setState(() {
            _status = _TurnstileStatus.verified;
            _errorMsg = null;
          });
          widget.onTokenChanged(tok);
        }
        return;
      }

      if (type == 'expired') {
        widget.onTokenChanged(null);
        setState(() {
          _status = _TurnstileStatus.expired;
          _errorMsg = 'Jeton expiré — actualisez la vérification.';
        });
        return;
      }

      if (type == 'error' || type == 'fallback_needed') {
        _loadWatchdog?.cancel();
        _activateFallback('Appuyez pour valider la sécurité CROU');
      }
    } catch (_) {}
  }

  void _activateFallback(String hint) {
    if (!mounted) return;
    if (_status == _TurnstileStatus.verified || _status == _TurnstileStatus.fallbackVerified) {
      return;
    }
    widget.onTokenChanged(null);
    setState(() {
      _status = _TurnstileStatus.fallbackPrompt;
      _errorMsg = hint;
    });
  }

  Future<void> _solveFallback() async {
    if (_status == _TurnstileStatus.fallbackChecking) return;
    setState(() {
      _status = _TurnstileStatus.fallbackChecking;
      _errorMsg = null;
    });
    final tok = await widget.api.fetchSecurityChallengeToken(widget.action);
    if (!mounted) return;
    if (tok != null && tok.isNotEmpty) {
      setState(() {
        _status = _TurnstileStatus.fallbackVerified;
        _errorMsg = null;
      });
      widget.onTokenChanged(tok);
    } else {
      setState(() {
        _status = _TurnstileStatus.fallbackPrompt;
        _errorMsg = 'Connexion instable. Touchez à nouveau pour valider.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final isVerified =
        _status == _TurnstileStatus.verified || _status == _TurnstileStatus.fallbackVerified;
    final useFallbackUi = _status == _TurnstileStatus.fallbackPrompt ||
        _status == _TurnstileStatus.fallbackChecking ||
        _status == _TurnstileStatus.fallbackVerified;

    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: c.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: isVerified
              ? const Color(0xFF10B981).withValues(alpha: 0.45)
              : c.border,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(
                isVerified ? Icons.verified_user_rounded : Icons.security_rounded,
                size: 15,
                color: isVerified ? const Color(0xFF10B981) : AppTheme.primary,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  isVerified
                      ? 'Sécurité Cloudflare Turnstile vérifiée'
                      : _status == _TurnstileStatus.expired
                          ? 'Vérification expirée'
                          : 'Vérification anti-bot Cloudflare',
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w700,
                    color: isVerified ? const Color(0xFF10B981) : c.fgSecondary,
                  ),
                ),
              ),
              InkWell(
                borderRadius: BorderRadius.circular(8),
                onTap: () => _loadWidget(_lastDark),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.refresh_rounded, size: 14, color: c.fgSecondary),
                      const SizedBox(width: 3),
                      Text(
                        'Actualiser',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: c.fgSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (useFallbackUi)
            InkWell(
              onTap: _status == _TurnstileStatus.fallbackVerified ? null : _solveFallback,
              borderRadius: BorderRadius.circular(12),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                decoration: BoxDecoration(
                  color: c.bg,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: _status == _TurnstileStatus.fallbackVerified
                        ? const Color(0xFF10B981).withValues(alpha: 0.45)
                        : c.border,
                  ),
                ),
                child: Row(
                  children: [
                    Container(
                      width: 24,
                      height: 24,
                      decoration: BoxDecoration(
                        color: _status == _TurnstileStatus.fallbackVerified
                            ? const Color(0xFF10B981)
                            : c.surface,
                        borderRadius: BorderRadius.circular(6),
                        border: Border.all(
                          color: _status == _TurnstileStatus.fallbackVerified
                              ? const Color(0xFF10B981)
                              : c.fgTertiary,
                          width: 1.6,
                        ),
                      ),
                      child: _status == _TurnstileStatus.fallbackChecking
                          ? const Padding(
                              padding: EdgeInsets.all(4),
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: AppTheme.primary,
                              ),
                            )
                          : _status == _TurnstileStatus.fallbackVerified
                              ? const Icon(Icons.check_rounded, size: 16, color: Colors.white)
                              : null,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _status == _TurnstileStatus.fallbackVerified
                                ? 'Vérification CROU validée'
                                : _status == _TurnstileStatus.fallbackChecking
                                    ? 'Validation en cours…'
                                    : 'Je ne suis pas un robot',
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w700,
                              color: c.fg,
                            ),
                          ),
                          if (_errorMsg != null)
                            Text(
                              _errorMsg!,
                              style: TextStyle(fontSize: 11, color: c.fgSecondary),
                            ),
                        ],
                      ),
                    ),
                    const Text(
                      'Cloudflare',
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w800,
                        color: AppTheme.primary,
                      ),
                    ),
                  ],
                ),
              ),
            )
          else
            ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: SizedBox(
                height: _webHeight,
                child: WebViewWidget(controller: _controller),
              ),
            ),
        ],
      ),
    );
  }
}
