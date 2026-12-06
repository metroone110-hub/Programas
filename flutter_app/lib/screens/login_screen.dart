import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import '../services/auth_service.dart';
import '../theme/app_theme.dart';

/// Auth portal matching `BlackGatewayPortal.tsx` (Connexion | Inscription | Admin)
class LoginScreen extends StatefulWidget {
  final AuthService authService;
  final ThemeController? themeController;

  const LoginScreen({
    super.key,
    required this.authService,
    this.themeController,
  });

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  // Student Login
  final _identifierController = TextEditingController();
  final _passwordController = TextEditingController();

  // OTP Login
  final _otpEmailController = TextEditingController();
  final _otpCodeController = TextEditingController();
  final _otpNameController = TextEditingController();
  final _otpMatController = TextEditingController();
  bool _useOtpMode = false;
  bool _otpSent = false;
  bool _otpNeedsProfile = false;
  String? _otpProofToken;

  // Student Registration + Card OCR
  final _regNameController = TextEditingController();
  final _regMatController = TextEditingController();
  final _regEmailController = TextEditingController();
  final _regPhoneController = TextEditingController();
  final _regPassController = TextEditingController();
  String _regCampus = 'Campus UPGC Korhogo';
  bool _isScanningCard = false;

  // Admin Login
  final _adminUserController = TextEditingController();
  final _adminPassController = TextEditingController();

  int _portalMode = 0; // 0 = Connexion, 1 = Inscription, 2 = Admin
  bool _isLoading = false;
  bool _obscurePass = true;
  String? _errorMessage;
  String? _infoMessage;

  @override
  void dispose() {
    _identifierController.dispose();
    _passwordController.dispose();
    _otpEmailController.dispose();
    _otpCodeController.dispose();
    _otpNameController.dispose();
    _otpMatController.dispose();
    _regNameController.dispose();
    _regMatController.dispose();
    _regEmailController.dispose();
    _regPhoneController.dispose();
    _regPassController.dispose();
    _adminUserController.dispose();
    _adminPassController.dispose();
    super.dispose();
  }

  Future<void> _handleStudentLogin() async {
    final id = _identifierController.text.trim();
    final pass = _passwordController.text.trim();
    if (id.isEmpty || pass.isEmpty) {
      setState(() => _errorMessage = 'Saisissez votre e-mail ou matricule et votre mot de passe.');
      return;
    }

    setState(() {
      _isLoading = true;
      _errorMessage = null;
      _infoMessage = null;
    });

    final res = id.contains('@')
        ? await widget.authService.loginWithEmail(email: id, password: pass)
        : await widget.authService.loginWithMatricule(matricule: id, password: pass);

    if (!mounted) return;
    setState(() => _isLoading = false);

    if (res['success'] != true) {
      setState(() => _errorMessage = res['message']?.toString() ?? 'Connexion impossible.');
    }
  }

  Future<void> _handleSendOtp() async {
    final email = _otpEmailController.text.trim();
    if (!email.contains('@')) {
      setState(() => _errorMessage = 'Saisissez une adresse e-mail valide.');
      return;
    }
    setState(() {
      _isLoading = true;
      _errorMessage = null;
      _infoMessage = null;
    });

    final res = await widget.authService.sendEmailOtp(email);
    if (!mounted) return;
    setState(() {
      _isLoading = false;
      if (res['success'] == true) {
        _otpSent = true;
        _infoMessage = 'Code à 6 chiffres envoyé à ${res['maskedEmail'] ?? email}.';
      } else {
        _errorMessage = res['message']?.toString();
      }
    });
  }

  Future<void> _handleVerifyOtp() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    final res = await widget.authService.verifyEmailOtp(
      email: _otpEmailController.text.trim(),
      otpCode: _otpNeedsProfile ? '' : _otpCodeController.text.trim(),
      otpProofToken: _otpProofToken,
      name: _otpNeedsProfile ? _otpNameController.text.trim() : null,
      matricule: _otpNeedsProfile ? _otpMatController.text.trim() : null,
    );

    if (!mounted) return;
    setState(() {
      _isLoading = false;
      if (res['success'] == true && res['needsProfileCompletion'] == true) {
        _otpNeedsProfile = true;
        _otpProofToken = res['otpProofToken']?.toString();
        _infoMessage = 'E-mail vérifié ! Complétez votre nom et matricule UPGC.';
      } else if (res['success'] != true) {
        _errorMessage = res['message']?.toString() ?? 'Code invalide.';
      }
    });
  }

  Future<void> _handleRegister() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    final res = await widget.authService.registerStudent(
      email: _regEmailController.text.trim(),
      password: _regPassController.text.trim(),
      name: _regNameController.text.trim(),
      matricule: _regMatController.text.trim(),
      phone: _regPhoneController.text.trim(),
      campus: _regCampus,
    );

    if (!mounted) return;
    setState(() => _isLoading = false);

    if (res['success'] != true) {
      setState(() => _errorMessage = res['message']?.toString() ?? 'Inscription échouée.');
    }
  }

  Future<void> _scanStudentCard(ImageSource source) async {
    try {
      final picker = ImagePicker();
      final picked = await picker.pickImage(
        source: source,
        maxWidth: 1400,
        imageQuality: 85,
      );
      if (picked == null) return;

      setState(() {
        _isScanningCard = true;
        _errorMessage = null;
        _infoMessage = 'Analyse OCR de votre carte UPGC en cours...';
      });

      final bytes = await picked.readAsBytes();
      final dataUrl = 'data:image/jpeg;base64,${base64Encode(bytes)}';
      final ocr = await widget.authService.scanStudentCardOcr(dataUrl);

      if (!mounted) return;
      setState(() {
        _isScanningCard = false;
        if (ocr['isStudentCard'] == true) {
          final name = (ocr['fullName'] ?? '').toString().trim();
          final mat = (ocr['matricule'] ?? '').toString().trim();
          final ufr = (ocr['ufrOrCampus'] ?? '').toString().trim();
          if (name.isNotEmpty) _regNameController.text = name;
          if (mat.isNotEmpty) _regMatController.text = mat;
          if (ufr.isNotEmpty) _regCampus = ufr;
          _infoMessage = 'Carte étudiant UPGC reconnue (${ocr['academicYear'] ?? 'UPGC'}) ! Vérifiez vos champs.';
        } else {
          _infoMessage = null;
          _errorMessage =
              (ocr['reason'] ?? ocr['error'] ?? 'Carte étudiant non reconnue sur la photo.').toString();
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _isScanningCard = false;
        _infoMessage = null;
        _errorMessage = 'Impossible d’ouvrir l’appareil photo.';
      });
    }
  }

  Future<void> _handleAdminLogin() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    final res = await widget.authService.loginAdmin(
      username: _adminUserController.text.trim(),
      password: _adminPassController.text.trim(),
    );

    if (!mounted) return;
    setState(() => _isLoading = false);

    if (res['success'] != true) {
      setState(() => _errorMessage = res['message']?.toString() ?? 'Accès admin refusé.');
    }
  }

  void _handleGoogleLogin({required bool isAdmin}) {
    HapticFeedback.lightImpact();
    final c = context.pColors;
    final googleEmailCtrl = TextEditingController(
      text: _identifierController.text.contains('@') ? _identifierController.text.trim() : '',
    );

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
        child: Container(
          decoration: BoxDecoration(
            color: c.surface,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
            border: Border.all(color: c.border),
          ),
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 26),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 38,
                  height: 4,
                  decoration: BoxDecoration(
                    color: c.fgSecondary.withValues(alpha: 0.3),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Row(
                children: [
                  Container(
                    width: 44,
                    height: 44,
                    decoration: BoxDecoration(
                      color: c.bg,
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: c.border),
                    ),
                    alignment: Alignment.center,
                    child: const GoogleBadgeIcon(size: 22),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          isAdmin ? 'Connexion Admin Google' : 'Connexion Google',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                            color: c.fg,
                          ),
                        ),
                        Text(
                          'Accès instantané par votre compte Google / Gmail',
                          style: TextStyle(fontSize: 12.5, color: c.fgSecondary),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 18),
              Text(
                'Entrez votre adresse Gmail pour recevoir votre code à 6 chiffres ou vous connecter :',
                style: TextStyle(fontSize: 13, color: c.fgSecondary, height: 1.35),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: googleEmailCtrl,
                keyboardType: TextInputType.emailAddress,
                autofocus: true,
                decoration: InputDecoration(
                  hintText: 'mon.compte@gmail.com',
                  labelText: 'Adresse Gmail',
                  prefixIcon: const Icon(Icons.mail_outline_rounded, size: 20),
                  filled: true,
                  fillColor: c.bg,
                ),
              ),
              const SizedBox(height: 16),
              SizedBox(
                height: 52,
                child: ElevatedButton.icon(
                  onPressed: () {
                    final email = googleEmailCtrl.text.trim();
                    if (email.isEmpty || !email.contains('@')) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(content: Text('Veuillez entrer une adresse Gmail valide.')),
                      );
                      return;
                    }
                    Navigator.of(ctx).pop();
                    setState(() {
                      _portalMode = 0;
                      _useOtpMode = true;
                      _otpEmailController.text = email;
                    });
                    _handleSendOtp();
                  },
                  icon: const Icon(Icons.arrow_forward_rounded, size: 18),
                  label: const Text('Continuer avec ce compte Google'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.primary,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildGoogleButton({required bool isAdmin}) {
    final c = context.pColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        InkWell(
          onTap: () => _handleGoogleLogin(isAdmin: isAdmin),
          borderRadius: BorderRadius.circular(20),
          child: Container(
            height: 56,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(
                color: AppTheme.primary.withValues(alpha: 0.38),
                width: 1.8,
              ),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.04),
                  blurRadius: 8,
                  offset: const Offset(0, 2),
                ),
              ],
            ),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                const GoogleBadgeIcon(size: 21),
                const SizedBox(width: 12),
                Text(
                  isAdmin ? 'Connexion Admin Google' : 'Continuer avec Google',
                  style: TextStyle(
                    fontSize: 15.5,
                    fontWeight: FontWeight.w800,
                    color: c.fg,
                  ),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 14),
        Row(
          children: [
            Expanded(child: Divider(color: c.border, height: 1)),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Text(
                isAdmin ? 'ou identifiants administrateur' : 'ou par identifiants',
                style: TextStyle(
                  fontSize: 12,
                  color: c.fgSecondary,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            Expanded(child: Divider(color: c.border, height: 1)),
          ],
        ),
        const SizedBox(height: 14),
      ],
    );
  }

  void _showRecoverySheet() {
    final c = context.pColors;
    final idCtrl = TextEditingController(text: _identifierController.text.trim());
    final otpCtrl = TextEditingController();
    final phoneCtrl = TextEditingController();
    final nameCtrl = TextEditingController();
    final newPassCtrl = TextEditingController();

    bool foundAccount = false;
    bool requiresOtp = true;
    String? accountSummary;
    String? sheetError;
    bool busy = false;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: c.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            18,
            20,
            MediaQuery.of(ctx).viewInsets.bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: Container(
                    width: 40,
                    height: 4,
                    margin: const EdgeInsets.only(bottom: 14),
                    decoration: BoxDecoration(
                      color: c.fgTertiary.withValues(alpha: 0.35),
                      borderRadius: BorderRadius.circular(2),
                    ),
                  ),
                ),
                Text(
                  'Activer ou réinitialiser mon accès',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: c.fg),
                ),
                const SizedBox(height: 5),
                Text(
                  'Saisissez votre e-mail ou matricule pour recevoir un code de vérification sécurisé.',
                  style: TextStyle(fontSize: 13, color: c.fgSecondary),
                ),
                const SizedBox(height: 14),
                if (sheetError != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: 12),
                    padding: const EdgeInsets.all(11),
                    decoration: BoxDecoration(
                      color: AppTheme.danger.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(14),
                    ),
                    child: Text(
                      sheetError!,
                      style: const TextStyle(color: AppTheme.danger, fontSize: 12.5, fontWeight: FontWeight.w600),
                    ),
                  ),
                TextField(
                  controller: idCtrl,
                  enabled: !foundAccount,
                  decoration: const InputDecoration(
                    labelText: 'E-mail ou Matricule',
                    prefixIcon: Icon(Icons.person_search_outlined),
                  ),
                ),
                if (!foundAccount) ...[
                  const SizedBox(height: 14),
                  ElevatedButton(
                    onPressed: busy
                        ? null
                        : () async {
                            setSheetState(() {
                              busy = true;
                              sheetError = null;
                            });
                            final res = await widget.authService.recoveryLookup(idCtrl.text);
                            setSheetState(() {
                              busy = false;
                              if (res['success'] == true && res['account'] is Map) {
                                foundAccount = true;
                                final acc = Map<String, dynamic>.from(res['account']);
                                requiresOtp = acc['requiresEmailOtp'] == true;
                                accountSummary =
                                    'Compte : ${acc['maskedName']} (${acc['maskedEmail'] ?? acc['campus']})';
                              } else {
                                sheetError = (res['message'] ?? 'Compte introuvable.').toString();
                              }
                            });
                          },
                    child: busy
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                          )
                        : const Text('Rechercher mon compte'),
                  ),
                ] else ...[
                  const SizedBox(height: 10),
                  if (accountSummary != null)
                    Container(
                      padding: const EdgeInsets.all(11),
                      decoration: BoxDecoration(
                        color: const Color(0xFFECFDF5),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Text(
                        accountSummary!,
                        style: const TextStyle(color: Color(0xFF065F46), fontSize: 12.5, fontWeight: FontWeight.w700),
                      ),
                    ),
                  const SizedBox(height: 12),
                  if (requiresOtp)
                    TextField(
                      controller: otpCtrl,
                      keyboardType: TextInputType.number,
                      maxLength: 6,
                      decoration: const InputDecoration(
                        labelText: 'Code OTP reçu par e-mail (6 chiffres)',
                        prefixIcon: Icon(Icons.mark_email_read_outlined),
                      ),
                    )
                  else ...[
                    TextField(
                      controller: nameCtrl,
                      decoration: const InputDecoration(labelText: 'Nom complet exact'),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      controller: phoneCtrl,
                      keyboardType: TextInputType.phone,
                      decoration: const InputDecoration(labelText: 'Numéro de téléphone'),
                    ),
                  ],
                  const SizedBox(height: 10),
                  TextField(
                    controller: newPassCtrl,
                    obscureText: true,
                    decoration: const InputDecoration(
                      labelText: 'Nouveau mot de passe (min 6 caractères)',
                      prefixIcon: Icon(Icons.lock_reset_outlined),
                    ),
                  ),
                  const SizedBox(height: 14),
                  ElevatedButton(
                    onPressed: busy
                        ? null
                        : () async {
                            setSheetState(() {
                              busy = true;
                              sheetError = null;
                            });
                            final res = await widget.authService.recoveryReset(
                              identifier: idCtrl.text,
                              otpCode: otpCtrl.text,
                              phoneInput: phoneCtrl.text,
                              nameInput: nameCtrl.text,
                              newPassword: newPassCtrl.text,
                            );
                            if (!ctx.mounted) return;
                            setSheetState(() => busy = false);
                            if (res['success'] == true) {
                              Navigator.pop(ctx);
                            } else {
                              setSheetState(() {
                                sheetError = (res['message'] ?? 'Échec de validation.').toString();
                              });
                            }
                          },
                    child: busy
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                          )
                        : const Text('Valider et me connecter'),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;

    return Scaffold(
      backgroundColor: c.bg,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // Top Programas Brand Row (matching BlackGatewayPortal)
                  Row(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(14),
                        child: Image.asset(
                          'assets/images/programas_logo.png',
                          width: 44,
                          height: 44,
                          fit: BoxFit.cover,
                          errorBuilder: (_, __, ___) => Container(
                            width: 44,
                            height: 44,
                            decoration: BoxDecoration(
                              color: AppTheme.primary,
                              borderRadius: BorderRadius.circular(14),
                            ),
                            child: const Icon(Icons.restaurant_rounded, color: Colors.white, size: 24),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Programas',
                              style: TextStyle(
                                fontSize: 21,
                                fontWeight: FontWeight.w800,
                                letterSpacing: -0.5,
                                color: c.fg,
                                height: 1.05,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              'CROU Korhogo · UPGC',
                              style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.fgSecondary),
                            ),
                          ],
                        ),
                      ),
                      if (widget.themeController != null)
                        Material(
                          color: c.surface,
                          shape: CircleBorder(side: BorderSide(color: c.border)),
                          child: InkWell(
                            customBorder: const CircleBorder(),
                            onTap: () {
                              HapticFeedback.lightImpact();
                              widget.themeController!.toggle();
                            },
                            child: SizedBox(
                              width: 40,
                              height: 40,
                              child: Icon(
                                c.isDark ? Icons.wb_sunny_rounded : Icons.nightlight_round,
                                color: c.isDark ? const Color(0xFFF59E0B) : AppTheme.primary,
                                size: 19,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),

                  const SizedBox(height: 20),

                  // Main .ios-card Gateway Container
                  IosCard(
                    radius: 28,
                    padding: const EdgeInsets.all(20),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        // 3-Segment Orange Pill Toggle: Connexion | Inscription | Admin
                        Container(
                          padding: const EdgeInsets.all(4),
                          decoration: BoxDecoration(
                            color: c.bg,
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(color: c.border),
                          ),
                          child: Row(
                            children: [
                              _PortalPill(
                                label: 'Connexion',
                                active: _portalMode == 0,
                                onTap: () => setState(() {
                                  _portalMode = 0;
                                  _errorMessage = null;
                                  _infoMessage = null;
                                }),
                              ),
                              _PortalPill(
                                label: 'Inscription',
                                active: _portalMode == 1,
                                onTap: () => setState(() {
                                  _portalMode = 1;
                                  _errorMessage = null;
                                  _infoMessage = null;
                                }),
                              ),
                              _PortalPill(
                                label: 'Admin',
                                active: _portalMode == 2,
                                onTap: () => setState(() {
                                  _portalMode = 2;
                                  _errorMessage = null;
                                  _infoMessage = null;
                                }),
                              ),
                            ],
                          ),
                        ),

                        const SizedBox(height: 18),

                        if (_errorMessage != null) ...[
                          _BannerMsg(text: _errorMessage!, isError: true),
                          const SizedBox(height: 12),
                        ],
                        if (_infoMessage != null) ...[
                          _BannerMsg(text: _infoMessage!, isError: false),
                          const SizedBox(height: 12),
                        ],

                        _buildGoogleButton(isAdmin: _portalMode == 2),

                        if (_portalMode == 0) _buildConnexionTab(context),
                        if (_portalMode == 1) _buildRegisterForm(context),
                        if (_portalMode == 2) _buildAdminForm(context),
                      ],
                    ),
                  ),

                  const SizedBox(height: 18),

                  // Institutional 200 FCFA Footer
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                    decoration: BoxDecoration(
                      color: c.surface,
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(color: c.border),
                    ),
                    child: Row(
                      children: [
                        const Icon(Icons.verified_user_outlined, color: AppTheme.primary, size: 19),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            'Application officielle CROU Korhogo · Tarif subventionné : 200 FCFA le repas.',
                            style: TextStyle(fontSize: 12, color: c.fgSecondary, height: 1.35),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildConnexionTab(BuildContext context) {
    final c = context.pColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Sub-mode switcher: Mot de passe (E-mail / Matricule) | Code par e-mail
        Container(
          padding: const EdgeInsets.all(4),
          decoration: BoxDecoration(
            color: c.bg,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: c.border),
          ),
          child: Row(
            children: [
              Expanded(
                child: GestureDetector(
                  onTap: () => setState(() {
                    _useOtpMode = false;
                    _errorMessage = null;
                  }),
                  child: Container(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    decoration: BoxDecoration(
                      color: !_useOtpMode ? c.surface : Colors.transparent,
                      borderRadius: BorderRadius.circular(10),
                      border: !_useOtpMode ? Border.all(color: c.border) : null,
                    ),
                    child: Text(
                      'E-mail ou Matricule',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: !_useOtpMode ? FontWeight.w800 : FontWeight.w600,
                        color: !_useOtpMode ? c.fg : c.fgSecondary,
                      ),
                    ),
                  ),
                ),
              ),
              Expanded(
                child: GestureDetector(
                  onTap: () => setState(() {
                    _useOtpMode = true;
                    _errorMessage = null;
                  }),
                  child: Container(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    decoration: BoxDecoration(
                      color: _useOtpMode ? c.surface : Colors.transparent,
                      borderRadius: BorderRadius.circular(10),
                      border: _useOtpMode ? Border.all(color: c.border) : null,
                    ),
                    child: Text(
                      'Code par e-mail',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: _useOtpMode ? FontWeight.w800 : FontWeight.w600,
                        color: _useOtpMode ? c.fg : c.fgSecondary,
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),

        if (!_useOtpMode) ...[
          TextField(
            controller: _identifierController,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(
              labelText: 'Adresse e-mail ou Matricule UPGC',
              hintText: 'ex: etudiant@gmail.com ou C10525...',
              prefixIcon: Icon(Icons.badge_outlined, size: 20),
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _passwordController,
            obscureText: _obscurePass,
            decoration: InputDecoration(
              labelText: 'Mot de passe',
              prefixIcon: const Icon(Icons.lock_outline_rounded, size: 20),
              suffixIcon: IconButton(
                icon: Icon(
                  _obscurePass ? Icons.visibility_outlined : Icons.visibility_off_outlined,
                  size: 19,
                ),
                onPressed: () => setState(() => _obscurePass = !_obscurePass),
              ),
            ),
          ),
          const SizedBox(height: 6),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: _showRecoverySheet,
              child: const Text(
                'Mot de passe oublié / Activer l’accès ?',
                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: AppTheme.primary),
              ),
            ),
          ),
          const SizedBox(height: 8),
          SizedBox(
            height: 54,
            child: ElevatedButton(
              onPressed: _isLoading ? null : _handleStudentLogin,
              child: _isLoading
                  ? const SizedBox(
                      height: 20,
                      width: 20,
                      child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                    )
                  : const Text('Se connecter'),
            ),
          ),
        ] else ...[
          TextField(
            controller: _otpEmailController,
            enabled: !_otpSent,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(
              labelText: 'Adresse Gmail / E-mail étudiant',
              prefixIcon: Icon(Icons.email_outlined, size: 20),
            ),
          ),
          const SizedBox(height: 14),
          if (!_otpSent)
            SizedBox(
              height: 54,
              child: ElevatedButton(
                onPressed: _isLoading ? null : _handleSendOtp,
                child: _isLoading
                    ? const SizedBox(
                        height: 20,
                        width: 20,
                        child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                      )
                    : const Text('Recevoir un code à 6 chiffres'),
              ),
            )
          else ...[
            if (!_otpNeedsProfile)
              TextField(
                controller: _otpCodeController,
                keyboardType: TextInputType.number,
                maxLength: 6,
                decoration: const InputDecoration(
                  labelText: 'Code à 6 chiffres',
                  prefixIcon: Icon(Icons.pin_outlined, size: 20),
                ),
              )
            else ...[
              TextField(
                controller: _otpNameController,
                decoration: const InputDecoration(labelText: 'Nom et Prénoms *'),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _otpMatController,
                textCapitalization: TextCapitalization.characters,
                decoration: const InputDecoration(labelText: 'Matricule UPGC *'),
              ),
            ],
            const SizedBox(height: 12),
            SizedBox(
              height: 54,
              child: ElevatedButton(
                onPressed: _isLoading ? null : _handleVerifyOtp,
                child: _isLoading
                    ? const SizedBox(
                        height: 20,
                        width: 20,
                        child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                      )
                    : Text(_otpNeedsProfile ? 'Créer et ouvrir mon compte' : 'Vérifier le code'),
              ),
            ),
            TextButton(
              onPressed: _isLoading
                  ? null
                  : () => setState(() {
                        _otpSent = false;
                        _otpNeedsProfile = false;
                        _otpCodeController.clear();
                      }),
              child: const Text('Changer d’adresse e-mail', style: TextStyle(fontSize: 12.5)),
            ),
          ],
        ],
      ],
    );
  }

  Widget _buildRegisterForm(BuildContext context) {
    final c = context.pColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // Orange-tinted OCR card scan box
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: AppTheme.primary.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: AppTheme.primary.withValues(alpha: 0.32)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Container(
                    width: 38,
                    height: 38,
                    decoration: BoxDecoration(
                      color: AppTheme.primary,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(Icons.credit_card_rounded, color: Colors.white, size: 20),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Pré-remplir avec ma carte d’étudiant',
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: c.fg),
                        ),
                        Text(
                          'Lecture automatique du Nom et Matricule UPGC',
                          style: TextStyle(fontSize: 11.5, color: c.fgSecondary),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: _isScanningCard ? null : () => _scanStudentCard(ImageSource.camera),
                      icon: _isScanningCard
                          ? const SizedBox(width: 15, height: 15, child: CircularProgressIndicator(strokeWidth: 2))
                          : const Icon(Icons.camera_alt_outlined, size: 16, color: AppTheme.primary),
                      label: Text(
                        _isScanningCard ? 'Analyse...' : 'Caméra',
                        style: const TextStyle(color: AppTheme.primary, fontSize: 12.5, fontWeight: FontWeight.w700),
                      ),
                      style: OutlinedButton.styleFrom(
                        side: BorderSide(color: AppTheme.primary.withValues(alpha: 0.4)),
                        backgroundColor: c.surface,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: _isScanningCard ? null : () => _scanStudentCard(ImageSource.gallery),
                      icon: const Icon(Icons.photo_library_outlined, size: 16, color: AppTheme.primary),
                      label: const Text(
                        'Galerie',
                        style: TextStyle(color: AppTheme.primary, fontSize: 12.5, fontWeight: FontWeight.w700),
                      ),
                      style: OutlinedButton.styleFrom(
                        side: BorderSide(color: AppTheme.primary.withValues(alpha: 0.4)),
                        backgroundColor: c.surface,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          controller: _regNameController,
          textCapitalization: TextCapitalization.words,
          decoration: const InputDecoration(
            labelText: 'Nom et Prénoms complets *',
            prefixIcon: Icon(Icons.person_outline_rounded, size: 20),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _regMatController,
          textCapitalization: TextCapitalization.characters,
          decoration: const InputDecoration(
            labelText: 'Matricule UPGC *',
            prefixIcon: Icon(Icons.badge_outlined, size: 20),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _regEmailController,
          keyboardType: TextInputType.emailAddress,
          decoration: const InputDecoration(
            labelText: 'Adresse e-mail *',
            prefixIcon: Icon(Icons.email_outlined, size: 20),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _regPhoneController,
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(
            labelText: 'Téléphone (Wave / MoMo)',
            prefixIcon: Icon(Icons.phone_outlined, size: 20),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _regPassController,
          obscureText: _obscurePass,
          decoration: InputDecoration(
            labelText: 'Mot de passe (min 6 caractères) *',
            prefixIcon: const Icon(Icons.lock_outline_rounded, size: 20),
            suffixIcon: IconButton(
              icon: Icon(_obscurePass ? Icons.visibility_outlined : Icons.visibility_off_outlined, size: 19),
              onPressed: () => setState(() => _obscurePass = !_obscurePass),
            ),
          ),
        ),
        const SizedBox(height: 16),
        SizedBox(
          height: 54,
          child: ElevatedButton(
            onPressed: _isLoading ? null : _handleRegister,
            child: _isLoading
                ? const SizedBox(
                    height: 20,
                    width: 20,
                    child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                  )
                : const Text('Créer mon compte étudiant'),
          ),
        ),
      ],
    );
  }

  Widget _buildAdminForm(BuildContext context) {
    final c = context.pColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: c.bg,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: c.border),
          ),
          child: Row(
            children: [
              const Icon(Icons.admin_panel_settings_rounded, color: AppTheme.primary, size: 20),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Accès réservé aux gérants & agents de contrôle CROU-K.',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          controller: _adminUserController,
          decoration: const InputDecoration(
            labelText: 'Identifiant agent CROU *',
            hintText: 'crouk_admin',
            prefixIcon: Icon(Icons.admin_panel_settings_outlined, size: 20),
          ),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _adminPassController,
          obscureText: true,
          decoration: const InputDecoration(
            labelText: 'Mot de passe administration *',
            prefixIcon: Icon(Icons.shield_outlined, size: 20),
          ),
        ),
        const SizedBox(height: 18),
        SizedBox(
          height: 54,
          child: ElevatedButton(
            onPressed: _isLoading ? null : _handleAdminLogin,
            style: ElevatedButton.styleFrom(
              backgroundColor: c.isDark ? AppTheme.primary : const Color(0xFF1D1D1F),
              foregroundColor: Colors.white,
            ),
            child: _isLoading
                ? const SizedBox(
                    height: 20,
                    width: 20,
                    child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                  )
                : const Text('Accéder au portail CROU'),
          ),
        ),
      ],
    );
  }
}

class _PortalPill extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _PortalPill({required this.label, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Expanded(
      child: GestureDetector(
        onTap: () {
          HapticFeedback.selectionClick();
          onTap();
        },
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 200),
          padding: const EdgeInsets.symmetric(vertical: 10),
          decoration: BoxDecoration(
            color: active ? AppTheme.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Text(
            label,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 13,
              fontWeight: active ? FontWeight.w800 : FontWeight.w600,
              color: active ? Colors.white : c.fgSecondary,
            ),
          ),
        ),
      ),
    );
  }
}

class _BannerMsg extends StatelessWidget {
  final String text;
  final bool isError;

  const _BannerMsg({required this.text, required this.isError});

  @override
  Widget build(BuildContext context) {
    final clr = isError ? AppTheme.danger : AppTheme.success;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: clr.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: clr.withValues(alpha: 0.3)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(isError ? Icons.error_outline : Icons.check_circle_outline, color: clr, size: 19),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: 12.5, color: clr, fontWeight: FontWeight.w600, height: 1.35),
            ),
          ),
        ],
      ),
    );
  }
}

class GoogleBadgeIcon extends StatelessWidget {
  final double size;
  const GoogleBadgeIcon({super.key, this.size = 20});

  @override
  Widget build(BuildContext context) {
    return CustomPaint(
      size: Size(size, size),
      painter: _GoogleLogoPainter(),
    );
  }
}

class _GoogleLogoPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final double s = size.width / 24.0;
    canvas.save();
    canvas.scale(s, s);

    // Blue
    final pBlue = Path()
      ..moveTo(23.745, 12.27)
      ..cubicTo(23.745, 11.57, 23.685, 10.87, 23.555, 10.2)
      ..lineTo(12.0, 10.2)
      ..lineTo(12.0, 14.71)
      ..lineTo(18.6, 14.71)
      ..cubicTo(18.31, 16.23, 17.46, 17.53, 16.2, 18.39)
      ..lineTo(16.2, 21.44)
      ..lineTo(20.08, 21.44)
      ..cubicTo(22.35, 19.35, 23.745, 16.27, 23.745, 12.27)
      ..close();
    canvas.drawPath(pBlue, Paint()..color = const Color(0xFF4285F4)..style = PaintingStyle.fill);

    // Green
    final pGreen = Path()
      ..moveTo(12.0, 24.0)
      ..cubicTo(15.3, 24.0, 18.08, 22.91, 20.105, 21.04)
      ..lineTo(16.225, 17.99)
      ..cubicTo(15.145, 18.71, 13.755, 19.15, 12.0, 19.15)
      ..cubicTo(8.75, 19.15, 5.99, 16.96, 5.005, 14.01)
      ..lineTo(1.01, 14.01)
      ..lineTo(1.01, 17.15)
      ..cubicTo(3.05, 21.2, 7.21, 24.0, 12.0, 24.0)
      ..close();
    canvas.drawPath(pGreen, Paint()..color = const Color(0xFF34A853)..style = PaintingStyle.fill);

    // Yellow
    final pYellow = Path()
      ..moveTo(5.005, 14.01)
      ..cubicTo(4.755, 13.29, 4.615, 12.52, 4.615, 11.72)
      ..cubicTo(4.615, 10.92, 4.755, 10.15, 5.005, 9.43)
      ..lineTo(5.005, 6.29)
      ..lineTo(1.01, 6.29)
      ..cubicTo(0.37, 7.56, 0.0, 9.01, 0.0, 11.72)
      ..cubicTo(0.0, 14.43, 0.37, 15.88, 1.01, 17.15)
      ..lineTo(5.005, 14.01)
      ..close();
    canvas.drawPath(pYellow, Paint()..color = const Color(0xFFFBBC05)..style = PaintingStyle.fill);

    // Red
    final pRed = Path()
      ..moveTo(12.0, 4.75)
      ..cubicTo(13.8, 4.75, 15.41, 5.37, 16.68, 6.58)
      ..lineTo(20.19, 3.07)
      ..cubicTo(18.075, 1.19, 15.3, 0.0, 12.0, 0.0)
      ..cubicTo(7.21, 0.0, 3.05, 2.8, 1.01, 6.86)
      ..lineTo(5.005, 10.0)
      ..cubicTo(5.99, 7.05, 8.75, 4.75, 12.0, 4.75)
      ..close();
    canvas.drawPath(pRed, Paint()..color = const Color(0xFFEA4335)..style = PaintingStyle.fill);

    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
