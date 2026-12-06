import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../models/models.dart';
import '../services/auth_service.dart';
import '../theme/app_theme.dart';

class PinScreen extends StatefulWidget {
  final AuthService authService;
  final VoidCallback onUnlocked;
  final bool isSetupMode;

  const PinScreen({
    super.key,
    required this.authService,
    required this.onUnlocked,
    this.isSetupMode = false,
  });

  @override
  State<PinScreen> createState() => _PinScreenState();
}

class _PinScreenState extends State<PinScreen> {
  String _enteredPin = '';
  String _firstSetupPin = '';
  bool _confirmingSetup = false;
  String? _errorMessage;
  bool _isChecking = false;

  void _onDigitPressed(String digit) {
    if (_enteredPin.length >= 4 || _isChecking) return;
    HapticFeedback.lightImpact();

    setState(() {
      _enteredPin += digit;
      _errorMessage = null;
    });

    if (_enteredPin.length == 4) {
      if (widget.isSetupMode) {
        _handleSetupStep();
      } else {
        _verifyPin();
      }
    }
  }

  void _onDeletePressed() {
    if (_enteredPin.isEmpty || _isChecking) return;
    HapticFeedback.selectionClick();
    setState(() {
      _enteredPin = _enteredPin.substring(0, _enteredPin.length - 1);
      _errorMessage = null;
    });
  }

  Future<void> _handleSetupStep() async {
    if (!_confirmingSetup) {
      setState(() {
        _firstSetupPin = _enteredPin;
        _enteredPin = '';
        _confirmingSetup = true;
      });
      return;
    }

    if (_enteredPin != _firstSetupPin) {
      HapticFeedback.heavyImpact();
      setState(() {
        _enteredPin = '';
        _firstSetupPin = '';
        _confirmingSetup = false;
        _errorMessage = 'Les deux codes PIN ne correspondent pas. Recommencez.';
      });
      return;
    }

    setState(() => _isChecking = true);
    final ok = await widget.authService.setPin(_enteredPin);
    if (!mounted) return;
    if (ok) {
      HapticFeedback.mediumImpact();
      widget.onUnlocked();
    } else {
      setState(() {
        _isChecking = false;
        _enteredPin = '';
        _errorMessage = 'Impossible d’enregistrer le code PIN. Réessayez.';
      });
    }
  }

  Future<void> _verifyPin() async {
    setState(() => _isChecking = true);
    final success = await widget.authService.verifyPin(_enteredPin);
    if (!mounted) return;

    if (success) {
      HapticFeedback.mediumImpact();
      widget.onUnlocked();
    } else {
      HapticFeedback.heavyImpact();
      final fails = widget.authService.failedPinCount;
      final remaining = (5 - fails).clamp(0, 5);

      setState(() {
        _isChecking = false;
        _enteredPin = '';
        if (remaining > 0) {
          _errorMessage =
              'Code PIN incorrect · $remaining tentative${remaining > 1 ? 's' : ''} restante${remaining > 1 ? 's' : ''}.';
        } else {
          _errorMessage = 'Compte bloqué suite à 5 tentatives de code PIN erronées.';
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final user = widget.authService.currentUser;
    final fails = widget.authService.failedPinCount;
    final isBlocked = !widget.isSetupMode && (widget.authService.isBlocked || fails >= 5);

    final titleText = widget.isSetupMode
        ? (_confirmingSetup ? 'Confirmer le code PIN' : 'Créer un code PIN')
        : 'Code PIN de sécurité';

    final subtitleText = widget.isSetupMode
        ? (_confirmingSetup
            ? 'Saisissez à nouveau vos 4 chiffres pour valider'
            : 'Protégez vos tickets repas et votre portefeuille CROU')
        : 'Saisissez votre code personnel à 4 chiffres';

    return Scaffold(
      backgroundColor: c.bg,
      appBar: widget.isSetupMode
          ? AppBar(
              backgroundColor: Colors.transparent,
              foregroundColor: c.fg,
              elevation: 0,
            )
          : null,
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 390),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 14),
              child: isBlocked
                  ? _buildBlockedAccountView(context, user)
                  : Column(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Column(
                          children: [
                            const SizedBox(height: 10),
                            Container(
                              width: 64,
                              height: 64,
                              decoration: BoxDecoration(
                                color: AppTheme.primary,
                                borderRadius: BorderRadius.circular(20),
                                boxShadow: [
                                  BoxShadow(
                                    color: AppTheme.primary.withValues(alpha: 0.34),
                                    blurRadius: 20,
                                    offset: const Offset(0, 8),
                                  ),
                                ],
                              ),
                              child: Icon(
                                widget.isSetupMode ? Icons.shield_outlined : Icons.lock_outline_rounded,
                                color: Colors.white,
                                size: 30,
                              ),
                            ),
                            const SizedBox(height: 16),
                            Text(
                              titleText,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 23,
                                fontWeight: FontWeight.w800,
                                letterSpacing: -0.5,
                                color: c.fg,
                              ),
                            ),
                            const SizedBox(height: 5),
                            Text(
                              subtitleText,
                              textAlign: TextAlign.center,
                              style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
                            ),
                            if (user != null) ...[
                              const SizedBox(height: 10),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                                decoration: BoxDecoration(
                                  color: c.surface,
                                  borderRadius: BorderRadius.circular(20),
                                  border: Border.all(color: c.border),
                                ),
                                child: Text(
                                  '${user.displayName} · ${user.matricule ?? user.uid}',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w700,
                                    color: c.fg,
                                  ),
                                ),
                              ),
                            ],
                            const SizedBox(height: 22),

                            // 4 PIN Dots
                            Row(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: List.generate(4, (index) {
                                final isFilled = index < _enteredPin.length;
                                return AnimatedContainer(
                                  duration: const Duration(milliseconds: 140),
                                  margin: const EdgeInsets.symmetric(horizontal: 9),
                                  width: isFilled ? 19 : 17,
                                  height: isFilled ? 19 : 17,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: isFilled ? AppTheme.primary : c.surface,
                                    border: Border.all(
                                      color: isFilled ? AppTheme.primary : c.border,
                                      width: 2,
                                    ),
                                    boxShadow: isFilled
                                        ? [
                                            BoxShadow(
                                              color: AppTheme.primary.withValues(alpha: 0.35),
                                              blurRadius: 10,
                                            ),
                                          ]
                                        : null,
                                  ),
                                );
                              }),
                            ),
                            const SizedBox(height: 14),
                            if (_isChecking)
                              const Padding(
                                padding: EdgeInsets.only(top: 6),
                                child: SizedBox(
                                  width: 22,
                                  height: 22,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2.2,
                                    color: AppTheme.primary,
                                  ),
                                ),
                              ),
                            if (_errorMessage != null)
                              Container(
                                margin: const EdgeInsets.only(top: 6),
                                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                                decoration: BoxDecoration(
                                  color: AppTheme.danger.withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(12),
                                  border: Border.all(color: AppTheme.danger.withValues(alpha: 0.3)),
                                ),
                                child: Text(
                                  _errorMessage!,
                                  textAlign: TextAlign.center,
                                  style: const TextStyle(
                                    fontSize: 12.5,
                                    color: AppTheme.danger,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                              ),
                          ],
                        ),

                        _buildKeypad(context),

                        Column(
                          children: [
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                              decoration: BoxDecoration(
                                color: c.surface,
                                borderRadius: BorderRadius.circular(14),
                                border: Border.all(color: c.border),
                              ),
                              child: Row(
                                children: [
                                  const Icon(Icons.verified_user_outlined, size: 16, color: AppTheme.primary),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      'Protection anti-fraude : blocage automatique après 5 codes erronés.',
                                      style: TextStyle(fontSize: 11, color: c.fgSecondary, height: 1.3),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            if (!widget.isSetupMode) ...[
                              const SizedBox(height: 6),
                              TextButton(
                                onPressed: () => widget.authService.logout(),
                                child: Text(
                                  'Se déconnecter / Changer de compte',
                                  style: TextStyle(
                                    color: c.fgSecondary,
                                    fontSize: 13,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ),
                            ] else
                              const SizedBox(height: 10),
                          ],
                        ),
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildKeypad(BuildContext context) {
    final c = context.pColors;
    return Column(
      children: [
        for (final row in const [
          ['1', '2', '3'],
          ['4', '5', '6'],
          ['7', '8', '9'],
          ['', '0', 'delete'],
        ])
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 5),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: row.map((key) {
                if (key.isEmpty) {
                  return const SizedBox(width: 74, height: 74);
                }
                if (key == 'delete') {
                  return SizedBox(
                    width: 74,
                    height: 74,
                    child: Material(
                      color: Colors.transparent,
                      shape: const CircleBorder(),
                      child: InkWell(
                        customBorder: const CircleBorder(),
                        onTap: _onDeletePressed,
                        child: Icon(Icons.backspace_outlined, color: c.fg, size: 24),
                      ),
                    ),
                  );
                }
                return SizedBox(
                  width: 74,
                  height: 74,
                  child: Material(
                    color: c.surface,
                    shape: CircleBorder(side: BorderSide(color: c.border, width: 1)),
                    elevation: 0,
                    child: InkWell(
                      customBorder: const CircleBorder(),
                      onTap: () => _onDigitPressed(key),
                      child: Center(
                        child: Text(
                          key,
                          style: TextStyle(
                            fontSize: 25,
                            fontWeight: FontWeight.w700,
                            color: c.fg,
                          ),
                        ),
                      ),
                    ),
                  ),
                );
              }).toList(),
            ),
          ),
      ],
    );
  }

  Widget _buildBlockedAccountView(BuildContext context, UserProfile? user) {
    final c = context.pColors;
    return Center(
      child: IosCard(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 72,
              height: 72,
              decoration: BoxDecoration(
                color: AppTheme.danger.withValues(alpha: 0.14),
                shape: BoxShape.circle,
                border: Border.all(color: AppTheme.danger, width: 2),
              ),
              child: const Icon(Icons.shield_outlined, color: AppTheme.danger, size: 36),
            ),
            const SizedBox(height: 18),
            Text(
              'Compte Étudiant Bloqué',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: c.fg),
            ),
            const SizedBox(height: 10),
            Text(
              user?.blockedReason ??
                  'Votre compte a été verrouillé suite à 5 tentatives de code PIN erronées.\n\n'
                      'Présentez-vous au Guichet Restauration du CROU Korhogo muni de votre carte d’étudiant physique.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13.5, color: c.fgSecondary, height: 1.48),
            ),
            const SizedBox(height: 20),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: () => widget.authService.syncProfile(),
                icon: Icon(Icons.refresh_rounded, color: c.fg),
                label: Text('Vérifier si débloqué', style: TextStyle(color: c.fg, fontWeight: FontWeight.w700)),
                style: OutlinedButton.styleFrom(
                  side: BorderSide(color: c.border),
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                ),
              ),
            ),
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: () => widget.authService.logout(),
                style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
                child: const Text('Retour à la connexion'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
