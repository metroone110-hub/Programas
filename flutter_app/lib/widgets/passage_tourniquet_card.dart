import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import '../models/models.dart';
import '../services/auth_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';

/// Collapsible Passage Tourniquet card matching `StudentNfcBadgeCard.tsx` (`compact: true`)
/// Displays student's matricule (`MAT:...`), active P2P turnstile sessions,
/// code input field, GPS-assisted validation, and instant status notice.
class PassageTourniquetCard extends StatefulWidget {
  final AuthService authService;
  final TicketService ticketService;

  const PassageTourniquetCard({
    super.key,
    required this.authService,
    required this.ticketService,
  });

  @override
  State<PassageTourniquetCard> createState() => _PassageTourniquetCardState();
}

class _PassageTourniquetCardState extends State<PassageTourniquetCard> {
  final TextEditingController _codeCtrl = TextEditingController();
  Timer? _pollTimer;

  bool _expanded = false;
  bool _isLoadingTurnstiles = false;
  bool _isSendingTap = false;
  List<TurnstileP2pSessionInfo> _sessions = const [];
  ({bool ok, String text})? _statusNotice;

  Position? _cachedGeo;
  DateTime? _cachedGeoAt;

  String get _cleanMat =>
      (widget.authService.currentUser?.matricule ?? '').trim().toUpperCase();
  bool get _needsRealMatricule =>
      _cleanMat.isEmpty || _cleanMat.startsWith('FB-');

  @override
  void dispose() {
    _pollTimer?.cancel();
    _codeCtrl.dispose();
    super.dispose();
  }

  void _toggleExpanded() {
    HapticFeedback.lightImpact();
    setState(() => _expanded = !_expanded);
    if (_expanded && !_needsRealMatricule) {
      unawaited(_getFastPosition());
      unawaited(_loadActiveTurnstiles());
      _pollTimer?.cancel();
      _pollTimer = Timer.periodic(
        const Duration(seconds: 6),
        (_) => unawaited(_loadActiveTurnstiles()),
      );
    } else {
      _pollTimer?.cancel();
      _pollTimer = null;
    }
  }

  Future<Position?> _getFastPosition() async {
    if (_cachedGeo != null &&
        _cachedGeoAt != null &&
        DateTime.now().difference(_cachedGeoAt!).inSeconds < 15) {
      return _cachedGeo;
    }
    try {
      final enabled = await Geolocator.isLocationServiceEnabled();
      if (!enabled) return null;
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.denied ||
          perm == LocationPermission.deniedForever) {
        return null;
      }
      try {
        final pos = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(
            accuracy: LocationAccuracy.high,
            timeLimit: Duration(milliseconds: 4500),
          ),
        );
        _cachedGeo = pos;
        _cachedGeoAt = DateTime.now();
        return pos;
      } catch (_) {
        final last = await Geolocator.getLastKnownPosition();
        if (last != null) {
          _cachedGeo = last;
          _cachedGeoAt = DateTime.now();
          return last;
        }
        return null;
      }
    } catch (_) {
      return null;
    }
  }

  Future<void> _loadActiveTurnstiles() async {
    if (_needsRealMatricule || _isLoadingTurnstiles) return;
    if (mounted) setState(() => _isLoadingTurnstiles = true);
    try {
      final res = await widget.ticketService.fetchActiveTurnstileP2pSessions();
      if (!mounted) return;
      if (res.success) {
        setState(() {
          _sessions = res.sessions;
          if (res.sessions.length == 1 && _codeCtrl.text.trim().isEmpty) {
            _codeCtrl.text = res.sessions.first.sessionCode;
          }
        });
      }
    } finally {
      if (mounted) setState(() => _isLoadingTurnstiles = false);
    }
  }

  Future<void> _handleValidatePassage([String? explicitCode]) async {
    if (_isSendingTap) return;
    if (_needsRealMatricule) {
      HapticFeedback.heavyImpact();
      setState(() => _statusNotice = (ok: false, text: 'Matricule requis.'));
      return;
    }
    final targetCode = (explicitCode ?? _codeCtrl.text)
        .trim()
        .toUpperCase()
        .replaceAll(RegExp(r'[^A-Z0-9]'), '');
    if (targetCode.isEmpty) {
      HapticFeedback.heavyImpact();
      setState(
        () => _statusNotice = (ok: false, text: 'Entrez le code du tourniquet.'),
      );
      return;
    }

    HapticFeedback.lightImpact();
    setState(() {
      _isSendingTap = true;
      _statusNotice = null;
    });

    try {
      final coords = await _getFastPosition();
      final res = await widget.ticketService.sendStudentTurnstileP2pTap(
        sessionCode: targetCode,
        lat: coords?.latitude,
        lng: coords?.longitude,
        accuracy: coords?.accuracy,
      );
      if (!mounted) return;
      if (res['success'] == true) {
        HapticFeedback.mediumImpact();
        final msg = (res['message'] ?? 'Passage validé.').toString();
        setState(() => _statusNotice = (ok: true, text: msg));
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(msg),
            backgroundColor: AppTheme.success,
          ),
        );
      } else {
        HapticFeedback.heavyImpact();
        setState(
          () => _statusNotice = (
            ok: false,
            text: (res['error'] ?? 'Refusé.').toString(),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _isSendingTap = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;

    return IosCard(
      radius: 22,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            borderRadius: BorderRadius.circular(14),
            onTap: _toggleExpanded,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: AppTheme.primary.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(
                      Icons.smartphone_rounded,
                      color: AppTheme.primary,
                      size: 20,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Passage Tourniquet',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -0.25,
                            color: c.fg,
                          ),
                        ),
                        const SizedBox(height: 1),
                        Text(
                          _needsRealMatricule
                              ? 'Matricule requis'
                              : 'MAT:$_cleanMat',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontFamily: 'monospace',
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: c.fgSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Icon(
                    _expanded
                        ? Icons.keyboard_arrow_up_rounded
                        : Icons.keyboard_arrow_down_rounded,
                    size: 22,
                    color: c.fgSecondary,
                  ),
                ],
              ),
            ),
          ),
          AnimatedSize(
            duration: const Duration(milliseconds: 220),
            curve: Curves.easeOutCubic,
            child: !_expanded
                ? const SizedBox.shrink()
                : Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (_sessions.isNotEmpty) ...[
                          Wrap(
                            spacing: 6,
                            runSpacing: 6,
                            children: _sessions.map((sess) {
                              final selected = _codeCtrl.text
                                      .trim()
                                      .toUpperCase() ==
                                  sess.sessionCode;
                              return InkWell(
                                borderRadius: BorderRadius.circular(10),
                                onTap: () {
                                  HapticFeedback.selectionClick();
                                  setState(
                                    () => _codeCtrl.text = sess.sessionCode,
                                  );
                                },
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                    vertical: 7,
                                  ),
                                  decoration: BoxDecoration(
                                    color: selected ? AppTheme.primary : c.bg,
                                    borderRadius: BorderRadius.circular(10),
                                    border: Border.all(
                                      color: selected
                                          ? AppTheme.primary
                                          : c.border,
                                    ),
                                  ),
                                  child: Text(
                                    '#${sess.sessionCode} (${sess.validCount}/${sess.targetCount})',
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontWeight: FontWeight.w700,
                                      color: selected ? Colors.white : c.fg,
                                    ),
                                  ),
                                ),
                              );
                            }).toList(),
                          ),
                          const SizedBox(height: 10),
                        ],
                        Row(
                          children: [
                            SizedBox(
                              width: 114,
                              child: TextField(
                                controller: _codeCtrl,
                                textCapitalization:
                                    TextCapitalization.characters,
                                maxLength: 8,
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  fontFamily: 'monospace',
                                  fontSize: 16,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: 1.5,
                                  color: c.fg,
                                ),
                                decoration: InputDecoration(
                                  counterText: '',
                                  hintText: 'Code',
                                  filled: true,
                                  fillColor: c.bg,
                                  contentPadding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                    vertical: 13,
                                  ),
                                  border: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(14),
                                    borderSide: BorderSide(color: c.border),
                                  ),
                                  enabledBorder: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(14),
                                    borderSide: BorderSide(color: c.border),
                                  ),
                                  focusedBorder: OutlineInputBorder(
                                    borderRadius: BorderRadius.circular(14),
                                    borderSide: const BorderSide(
                                      color: AppTheme.primary,
                                      width: 1.5,
                                    ),
                                  ),
                                ),
                                onChanged: (_) => setState(() {}),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: SizedBox(
                                height: 48,
                                child: ElevatedButton.icon(
                                  onPressed:
                                      (_isSendingTap || _needsRealMatricule)
                                          ? null
                                          : () => _handleValidatePassage(),
                                  icon: _isSendingTap
                                      ? const SizedBox(
                                          width: 16,
                                          height: 16,
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                            color: Colors.white,
                                          ),
                                        )
                                      : const Icon(Icons.send_rounded, size: 17),
                                  label: Text(
                                    _isSendingTap ? 'Envoi...' : 'Valider',
                                    style: const TextStyle(
                                      fontSize: 15,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  style: ElevatedButton.styleFrom(
                                    minimumSize: const Size(44, 48),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 14,
                                    ),
                                    shape: RoundedRectangleBorder(
                                      borderRadius: BorderRadius.circular(14),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Material(
                              color: c.bg,
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(14),
                                side: BorderSide(color: c.border),
                              ),
                              child: InkWell(
                                borderRadius: BorderRadius.circular(14),
                                onTap: _isLoadingTurnstiles
                                    ? null
                                    : () {
                                        HapticFeedback.lightImpact();
                                        _loadActiveTurnstiles();
                                      },
                                child: SizedBox(
                                  width: 48,
                                  height: 48,
                                  child: _isLoadingTurnstiles
                                      ? const Padding(
                                          padding: EdgeInsets.all(14),
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                            color: AppTheme.primary,
                                          ),
                                        )
                                      : Icon(
                                          Icons.refresh_rounded,
                                          size: 20,
                                          color: c.fgSecondary,
                                        ),
                                ),
                              ),
                            ),
                          ],
                        ),
                        if (_statusNotice != null) ...[
                          const SizedBox(height: 10),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 10,
                            ),
                            decoration: BoxDecoration(
                              color: (_statusNotice!.ok
                                      ? AppTheme.success
                                      : AppTheme.danger)
                                  .withValues(alpha: 0.12),
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: Row(
                              children: [
                                Icon(
                                  _statusNotice!.ok
                                      ? Icons.check_rounded
                                      : Icons.error_outline_rounded,
                                  size: 18,
                                  color: _statusNotice!.ok
                                      ? AppTheme.success
                                      : AppTheme.danger,
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    _statusNotice!.text,
                                    style: TextStyle(
                                      fontSize: 13.5,
                                      fontWeight: FontWeight.w700,
                                      color: _statusNotice!.ok
                                          ? AppTheme.success
                                          : AppTheme.danger,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
          ),
        ],
      ),
    );
  }
}
