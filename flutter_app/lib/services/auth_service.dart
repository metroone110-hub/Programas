import 'dart:async';
import 'dart:convert';
import 'package:app_links/app_links.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/models.dart';
import 'api_client.dart';
import 'pin_crypto.dart';

class AuthService extends ChangeNotifier {
  static const String _userStorageKey = 'programas_user_profile_v2';
  static const String _syncTokenKey = 'programas_sync_token_v2';
  static const String _adminTokenKey = 'programas_admin_token_v2';
  static const String _fbIdTokenKey = 'programas_fb_id_token_v2';

  final ApiClient api;
  final FlutterSecureStorage _secureStorage = const FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );

  UserProfile? _currentUser;
  String? _syncToken;
  String? _adminToken;
  String? _fbIdToken;
  bool _isInitialized = false;
  bool _isGoogleAuthLoading = false;
  String? _googleAuthError;
  String _pendingGoogleMode = 'student';
  final AppLinks _appLinks = AppLinks();
  StreamSubscription<Uri>? _deepLinkSub;

  AuthService(this.api) {
    _init();
  }

  UserProfile? get currentUser => _currentUser;
  String? get syncToken => _syncToken;
  String? get adminToken => _adminToken;
  String? get fbIdToken => _fbIdToken;
  bool get isGoogleAuthLoading => _isGoogleAuthLoading;
  String? get googleAuthError => _googleAuthError;
  bool get isAuthenticated => _currentUser != null;
  bool get isAdmin =>
      _currentUser?.role == 'admin' &&
      ((_adminToken?.isNotEmpty ?? false) || (_fbIdToken?.isNotEmpty ?? false));
  bool get isBlocked => _currentUser?.isBlocked ?? false;
  bool get isInitialized => _isInitialized;
  int get failedPinCount => _currentUser?.pinFails ?? 0;
  bool get hasPin => _currentUser?.hasPin ?? false;

  Future<void> _init() async {
    try {
      _syncToken = await _secureStorage.read(key: _syncTokenKey);
      _adminToken = await _secureStorage.read(key: _adminTokenKey);
      if (_adminToken != null && _adminToken!.isNotEmpty) {
        api.adminToken = _adminToken;
      }
      _fbIdToken = await _secureStorage.read(key: _fbIdTokenKey);
      if (_fbIdToken != null && _fbIdToken!.isNotEmpty) {
        api.fbIdToken = _fbIdToken;
      }

      final userRaw = await _secureStorage.read(key: _userStorageKey);
      if (userRaw != null && userRaw.isNotEmpty) {
        final Map<String, dynamic> data = jsonDecode(userRaw);
        _currentUser = UserProfile.fromJson(data);
      }
    } catch (e) {
      debugPrint('Erreur chargement session sécurisée: $e');
    }

    _initDeepLinks();
    _isInitialized = true;
    notifyListeners();

    if (_currentUser != null && !isAdmin && (_syncToken?.isNotEmpty ?? false)) {
      syncProfile().catchError((_) => false);
    }
  }

  void _initDeepLinks() {
    _deepLinkSub?.cancel();
    _deepLinkSub = _appLinks.uriLinkStream.listen(
      (uri) => unawaited(_handleIncomingDeepLink(uri)),
      onError: (_) {},
    );
    unawaited(_appLinks.getInitialLink().then((uri) {
      if (uri != null) {
        unawaited(_handleIncomingDeepLink(uri));
      }
    }).catchError((_) {}));
  }

  void clearGoogleAuthError() {
    if (_googleAuthError != null) {
      _googleAuthError = null;
      notifyListeners();
    }
  }

  void cancelPendingGoogleAuth() {
    if (_isGoogleAuthLoading) {
      _isGoogleAuthLoading = false;
      notifyListeners();
    }
  }

  Future<void> startGoogleFirebaseAuth({bool isAdmin = false}) async {
    _pendingGoogleMode = isAdmin ? 'admin' : 'student';
    _googleAuthError = null;
    _isGoogleAuthLoading = true;
    notifyListeners();
    final url = Uri.parse(
      '${ApiClient.baseUrl}/api/auth/google-app?mode=$_pendingGoogleMode',
    );
    try {
      var opened = await launchUrl(url, mode: LaunchMode.externalApplication);
      if (!opened) {
        opened = await launchUrl(url, mode: LaunchMode.inAppBrowserView);
      }
      if (!opened) {
        _isGoogleAuthLoading = false;
        _googleAuthError = 'Impossible d’ouvrir la page Google Firebase.';
        notifyListeners();
      }
    } catch (_) {
      _isGoogleAuthLoading = false;
      _googleAuthError = 'Impossible d’ouvrir la page de connexion Google.';
      notifyListeners();
    }
  }

  Future<void> _handleIncomingDeepLink(Uri uri) async {
    if (uri.scheme != 'programas' || uri.host != 'auth') return;
    final cancelled = uri.queryParameters['cancel'] == '1';
    final code = (uri.queryParameters['code'] ?? '').trim();
    final mode = (uri.queryParameters['mode'] ?? _pendingGoogleMode).trim();
    if (cancelled || code.isEmpty) {
      _isGoogleAuthLoading = false;
      notifyListeners();
      return;
    }
    _isGoogleAuthLoading = true;
    _googleAuthError = null;
    notifyListeners();
    try {
      try {
        await closeInAppWebView();
      } catch (_) {}
      final exRes = await api.postJson(
        '/api/auth/google-bridge-exchange',
        body: {'code': code},
      );
      final idToken = (exRes['idToken'] ?? '').toString().trim();
      if (exRes['success'] != true || idToken.isEmpty) {
        _isGoogleAuthLoading = false;
        _googleAuthError =
            (exRes['error'] ?? 'Session Google expirée. Réessayez.').toString();
        notifyListeners();
        return;
      }
      final syncRes = await api.postJson(
        '/api/student/firebase-sync',
        extraHeaders: {'Authorization': 'Bearer $idToken'},
        body: {'authProvider': 'firebase_google'},
      );
      if (syncRes['success'] == true && syncRes['user'] is Map) {
        final user = UserProfile.fromJson(
          Map<String, dynamic>.from(syncRes['user']),
        );
        if (mode == 'admin' && user.role != 'admin') {
          _isGoogleAuthLoading = false;
          _googleAuthError =
              'Ce compte Google n’est pas enregistré comme administrateur CROU-K.';
          notifyListeners();
          return;
        }
        _isGoogleAuthLoading = false;
        _googleAuthError = null;
        await _persistSession(
          user: user,
          syncToken: syncRes['syncToken']?.toString(),
          adminToken: syncRes['adminToken']?.toString(),
          fbIdToken: idToken,
        );
      } else {
        _isGoogleAuthLoading = false;
        _googleAuthError =
            (syncRes['error'] ?? 'Impossible de synchroniser le compte Google.').toString();
        notifyListeners();
      }
    } catch (_) {
      _isGoogleAuthLoading = false;
      _googleAuthError = 'Erreur réseau pendant la connexion Google.';
      notifyListeners();
    }
  }

  Future<void> _persistSession({
    required UserProfile user,
    String? syncToken,
    String? adminToken,
    String? fbIdToken,
  }) async {
    _currentUser = user;
    if (syncToken != null && syncToken.isNotEmpty) {
      _syncToken = syncToken;
      await _secureStorage.write(key: _syncTokenKey, value: syncToken);
    }
    if (adminToken != null && adminToken.isNotEmpty) {
      _adminToken = adminToken;
      api.adminToken = adminToken;
      await _secureStorage.write(key: _adminTokenKey, value: adminToken);
    }
    if (fbIdToken != null && fbIdToken.isNotEmpty) {
      _fbIdToken = fbIdToken;
      api.fbIdToken = fbIdToken;
      await _secureStorage.write(key: _fbIdTokenKey, value: fbIdToken);
    }
    await _secureStorage.write(
      key: _userStorageKey,
      value: jsonEncode(user.toJson()),
    );
    notifyListeners();
  }

  Future<String?> _resolveTurnstileToken(String action, String? widgetToken) async {
    final clean = widgetToken?.trim();
    if (clean != null && clean.isNotEmpty) return clean;
    return api.fetchSecurityChallengeToken(action);
  }

  Future<Map<String, dynamic>> loginWithEmail({
    required String email,
    required String password,
    String? turnstileToken,
  }) async {
    final cleanEmail = email.trim().toLowerCase();
    final cleanPass = password.trim();
    if (cleanEmail.isEmpty || !cleanEmail.contains('@')) {
      return {'success': false, 'message': 'Veuillez saisir une adresse e-mail valide.'};
    }
    if (cleanPass.isEmpty) {
      return {'success': false, 'message': 'Veuillez saisir votre mot de passe.'};
    }

    try {
      final challengeToken = await _resolveTurnstileToken('login', turnstileToken);
      if (challengeToken == null) {
        return {
          'success': false,
          'turnstileError': true,
          'message': 'Validez d\x27abord la vérification Cloudflare Turnstile.',
        };
      }

      final res = await api.postJson(
        '/api/student/email-login',
        body: {
          'email': cleanEmail,
          'password': cleanPass,
          'turnstileToken': challengeToken,
        },
      );

      if (res['success'] == true && res['user'] is Map) {
        final user = UserProfile.fromJson(Map<String, dynamic>.from(res['user']));
        await _persistSession(user: user, syncToken: res['syncToken']?.toString());
        return {'success': true, 'user': user};
      }

      return {
        'success': false,
        'needsVaultPasswordSetup': res['needsVaultPasswordSetup'] == true,
        'message': (res['error'] ?? res['message'] ?? 'Connexion impossible.').toString(),
      };
    } catch (_) {
      return {
        'success': false,
        'message': 'Connexion réseau impossible. Vérifiez votre accès internet.',
      };
    }
  }

  Future<Map<String, dynamic>> loginWithMatricule({
    required String matricule,
    required String password,
    String? turnstileToken,
  }) async {
    final cleanMat = matricule.trim().toUpperCase();
    final cleanPass = password.trim();
    if (cleanMat.isEmpty || cleanPass.isEmpty) {
      return {'success': false, 'message': 'Matricule et mot de passe requis.'};
    }

    try {
      final challengeToken = await _resolveTurnstileToken('login', turnstileToken);
      if (challengeToken == null) {
        return {
          'success': false,
          'turnstileError': true,
          'message': 'Validez d\x27abord la vérification Cloudflare Turnstile.',
        };
      }

      final res = await api.postJson(
        '/api/student/matricule-login',
        body: {
          'matricule': cleanMat,
          'password': cleanPass,
          'turnstileToken': challengeToken,
        },
      );

      if (res['success'] == true && res['user'] is Map) {
        final user = UserProfile.fromJson(Map<String, dynamic>.from(res['user']));
        await _persistSession(user: user, syncToken: res['syncToken']?.toString());
        return {'success': true, 'user': user};
      }

      return {
        'success': false,
        'needsVaultPasswordSetup': res['needsVaultPasswordSetup'] == true,
        'message': (res['error'] ?? res['message'] ?? 'Identifiants incorrects.').toString(),
      };
    } catch (_) {
      return {
        'success': false,
        'message': 'Connexion réseau impossible. Réessayez.',
      };
    }
  }

  Future<Map<String, dynamic>> sendEmailOtp(String email, {String? turnstileToken}) async {
    final cleanEmail = email.trim().toLowerCase();
    if (cleanEmail.isEmpty || !cleanEmail.contains('@')) {
      return {'success': false, 'message': 'Adresse e-mail invalide.'};
    }

    try {
      final challengeToken = await _resolveTurnstileToken('login', turnstileToken);
      if (challengeToken == null) {
        return {'success': false, 'turnstileError': true, 'message': 'Validez la sécurité Cloudflare Turnstile.'};
      }

      final res = await api.postJson(
        '/api/student/email-otp-send',
        body: {
          'email': cleanEmail,
          'turnstileToken': challengeToken,
        },
      );
      return {
        'success': res['success'] == true,
        'accountExists': res['accountExists'] == true,
        'maskedEmail': res['maskedEmail']?.toString(),
        'message': (res['error'] ?? res['message'] ?? 'Code envoyé par e-mail.').toString(),
      };
    } catch (_) {
      return {'success': false, 'message': 'Erreur réseau lors de l\'envoi du code.'};
    }
  }

  Future<Map<String, dynamic>> verifyEmailOtp({
    required String email,
    String otpCode = '',
    String? otpProofToken,
    String? name,
    String? matricule,
    String? phone,
    String? campus,
  }) async {
    try {
      final res = await api.postJson(
        '/api/student/email-otp-verify',
        body: {
          'email': email.trim().toLowerCase(),
          if (otpCode.isNotEmpty) 'otpCode': otpCode.trim(),
          if (otpProofToken != null && otpProofToken.isNotEmpty) 'otpProofToken': otpProofToken,
          if (name != null && name.trim().isNotEmpty) 'name': name.trim(),
          if (matricule != null && matricule.trim().isNotEmpty)
            'matricule': matricule.trim().toUpperCase(),
          if (phone != null && phone.trim().isNotEmpty) 'phone': phone.trim(),
          if (campus != null && campus.trim().isNotEmpty) 'campus': campus.trim(),
        },
      );

      if (res['success'] == true && res['needsProfileCompletion'] == true) {
        return {
          'success': true,
          'needsProfileCompletion': true,
          'otpProofToken': res['otpProofToken']?.toString(),
          'verifiedEmail': res['verifiedEmail']?.toString(),
        };
      }

      if (res['success'] == true && res['user'] is Map) {
        final user = UserProfile.fromJson(Map<String, dynamic>.from(res['user']));
        await _persistSession(user: user, syncToken: res['syncToken']?.toString());
        return {'success': true, 'user': user};
      }

      return {
        'success': false,
        'message': (res['error'] ?? res['message'] ?? 'Code incorrect.').toString(),
      };
    } catch (_) {
      return {'success': false, 'message': 'Erreur réseau lors de la vérification.'};
    }
  }

  Future<Map<String, dynamic>> registerStudent({
    required String email,
    required String password,
    required String name,
    required String matricule,
    String phone = '',
    String campus = 'Campus UPGC Korhogo',
    String? turnstileToken,
  }) async {
    try {
      final challengeToken = await _resolveTurnstileToken('register', turnstileToken);
      if (challengeToken == null) {
        return {'success': false, 'turnstileError': true, 'message': 'Validez la sécurité Cloudflare Turnstile.'};
      }

      final res = await api.postJson(
        '/api/student/email-register',
        body: {
          'email': email.trim().toLowerCase(),
          'password': password.trim(),
          'name': name.trim(),
          'matricule': matricule.trim().toUpperCase(),
          'phone': phone.trim(),
          'campus': campus.trim(),
          'turnstileToken': challengeToken,
        },
      );

      if (res['success'] == true && res['user'] is Map) {
        final user = UserProfile.fromJson(Map<String, dynamic>.from(res['user']));
        await _persistSession(user: user, syncToken: res['syncToken']?.toString());
        return {'success': true, 'user': user};
      }

      return {
        'success': false,
        'message': (res['error'] ?? res['message'] ?? 'Inscription impossible.').toString(),
      };
    } catch (_) {
      return {'success': false, 'message': 'Erreur réseau lors de la création du compte.'};
    }
  }

  Future<Map<String, dynamic>> scanStudentCardOcr(String dataUrlImage) async {
    try {
      return await api.postJson(
        '/api/gemini/scan-student-card',
        body: {'base64Image': dataUrlImage},
      );
    } catch (_) {
      return {
        'detected': false,
        'isStudentCard': false,
        'error': 'Analyse OCR indisponible hors connexion.',
      };
    }
  }

  Future<Map<String, dynamic>> recoveryLookup(String identifier, {String? turnstileToken}) async {
    try {
      final challengeToken = await _resolveTurnstileToken('login', turnstileToken);
      if (challengeToken == null) {
        return {'success': false, 'message': 'Serveur de sécurité injoignable.'};
      }
      return await api.postJson(
        '/api/student/recovery-lookup',
        body: {
          'identifier': identifier.trim(),
          'turnstileToken': challengeToken,
        },
      );
    } catch (_) {
      return {'success': false, 'message': 'Erreur réseau.'};
    }
  }

  Future<Map<String, dynamic>> recoveryReset({
    required String identifier,
    String otpCode = '',
    String phoneInput = '',
    String nameInput = '',
    required String newPassword,
    String? turnstileToken,
  }) async {
    try {
      final challengeToken = await _resolveTurnstileToken('login', turnstileToken);
      if (challengeToken == null) {
        return {'success': false, 'message': 'Serveur de sécurité injoignable.'};
      }
      final res = await api.postJson(
        '/api/student/recovery-reset',
        body: {
          'identifier': identifier.trim(),
          if (otpCode.isNotEmpty) 'otpCode': otpCode.trim(),
          if (phoneInput.isNotEmpty) 'phoneInput': phoneInput.trim(),
          if (nameInput.isNotEmpty) 'nameInput': nameInput.trim(),
          'newPass': newPassword.trim(),
          'turnstileToken': challengeToken,
        },
      );
      if (res['success'] == true && res['user'] is Map) {
        final user = UserProfile.fromJson(Map<String, dynamic>.from(res['user']));
        await _persistSession(user: user, syncToken: res['syncToken']?.toString());
      }
      return res;
    } catch (_) {
      return {'success': false, 'message': 'Erreur réseau.'};
    }
  }

  Future<Map<String, dynamic>> loginAdmin({
    required String username,
    required String password,
    String? turnstileToken,
  }) async {
    final cleanUser = username.trim().toLowerCase();
    final cleanPass = password.trim();
    if (cleanUser.isEmpty || cleanPass.isEmpty) {
      return {'success': false, 'message': 'Identifiant et mot de passe admin requis.'};
    }

    try {
      final challengeToken = await _resolveTurnstileToken('login', turnstileToken);
      if (challengeToken == null) {
        return {'success': false, 'message': 'Serveur de sécurité injoignable.'};
      }

      final res = await api.postJson(
        '/api/admin/login',
        body: {
          'username': cleanUser,
          'password': cleanPass,
          'turnstileToken': challengeToken,
        },
      );

      if (res['success'] == true && res['adminToken'] != null && res['user'] is Map) {
        final user = UserProfile.fromJson(Map<String, dynamic>.from(res['user']));
        await _persistSession(
          user: user,
          adminToken: res['adminToken'].toString(),
        );
        return {'success': true, 'user': user};
      }

      return {
        'success': false,
        'message': (res['error'] ?? res['message'] ?? 'Identifiant ou mot de passe admin invalide.').toString(),
      };
    } catch (_) {
      return {'success': false, 'message': 'Erreur réseau connexion admin.'};
    }
  }

  Future<bool> syncProfile() async {
    if (_currentUser == null || (_syncToken?.isEmpty ?? true)) return false;
    try {
      final res = await api.postJson(
        '/api/tickets/sync',
        body: {
          'matricule': _currentUser!.matricule ?? '',
          'syncToken': _syncToken,
        },
      );
      if (res['success'] != true) return false;

      final ticketsRaw = res['savedTickets'] as List<dynamic>? ?? const [];
      final syncedTickets = ticketsRaw
          .whereType<Map>()
          .map((t) => MealTicket.fromJson(Map<String, dynamic>.from(t)))
          .toList();

      final adminResetPin = res.containsKey('pinHash') &&
          (res['pinHash'] == null || res['pinHash'].toString().isEmpty);

      final updated = _currentUser!.copyWith(
        matricule: res['matricule']?.toString() ?? _currentUser!.matricule,
        photoURL: res['photoURL']?.toString() ?? _currentUser!.photoURL,
        savedTickets: syncedTickets,
        isBlocked: res['isBlocked'] == true,
        blockedReason: res['blockedReason']?.toString(),
        pinSalt: res['pinSalt']?.toString() ?? _currentUser!.pinSalt,
        pinHash: res['pinHash']?.toString() ?? _currentUser!.pinHash,
        pinFails: (res['pinFails'] as num?)?.toInt() ?? _currentUser!.pinFails,
        clearPin: adminResetPin,
      );
      await _persistSession(user: updated);
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<bool> verifyPin(String enteredPin) async {
    final user = _currentUser;
    if (user == null || !user.hasPin) return true;

    final candidateHash = await CryptoHelper.hashPin(enteredPin, user.pinSalt!);
    if (candidateHash == user.pinHash) {
      final updated = user.copyWith(pinFails: 0);
      await _persistSession(user: updated);
      if (_syncToken != null) {
        api.postJson('/api/student/pin', body: {
          'action': 'update_fails',
          'matricule': user.matricule ?? '',
          'syncToken': _syncToken,
          'pinFails': 0,
        }).catchError((_) => <String, dynamic>{});
      }
      return true;
    }

    final nextFails = user.pinFails + 1;
    if (nextFails >= 5) {
      const reason = 'Compte bloqué suite à 5 tentatives de code PIN erronées.';
      final blocked = user.copyWith(
        isBlocked: true,
        blockedReason: reason,
        blockedAt: DateTime.now().toIso8601String(),
        pinFails: 5,
      );
      await _persistSession(user: blocked);
      if (_syncToken != null) {
        api.postJson('/api/student/pin', body: {
          'action': 'block',
          'matricule': user.matricule ?? '',
          'syncToken': _syncToken,
          'reason': reason,
        }).catchError((_) => <String, dynamic>{});
      }
    } else {
      final updated = user.copyWith(pinFails: nextFails);
      await _persistSession(user: updated);
      if (_syncToken != null) {
        api.postJson('/api/student/pin', body: {
          'action': 'update_fails',
          'matricule': user.matricule ?? '',
          'syncToken': _syncToken,
          'pinFails': nextFails,
        }).catchError((_) => <String, dynamic>{});
      }
    }
    return false;
  }

  Future<bool> setPin(String newPin) async {
    final user = _currentUser;
    if (user == null || newPin.length != 4) return false;

    final salt = CryptoHelper.generatePinSaltHex();
    final hash = await CryptoHelper.hashPin(newPin, salt);

    if (_syncToken != null) {
      final res = await api.postJson('/api/student/pin', body: {
        'action': 'save_pin',
        'matricule': user.matricule ?? '',
        'syncToken': _syncToken,
        'pinSalt': salt,
        'pinHash': hash,
      });
      if (res['success'] != true) return false;
    }

    final updated = user.copyWith(pinSalt: salt, pinHash: hash, pinFails: 0);
    await _persistSession(user: updated);
    return true;
  }

  Future<Map<String, dynamic>> updateProfile({
    required String displayName,
    String phone = '',
    String campus = 'Campus UPGC Korhogo',
    String? photoURL,
  }) async {
    final hasSync = _syncToken != null && _syncToken!.isNotEmpty;
    final hasFb = _fbIdToken != null && _fbIdToken!.isNotEmpty;
    if (_currentUser == null || (!hasSync && !hasFb)) {
      return {'success': false, 'message': 'Session requise.'};
    }
    try {
      final res = await api.postJson(
        '/api/student/update-profile',
        extraHeaders: hasFb ? {'Authorization': 'Bearer $_fbIdToken'} : null,
        body: {
          'matricule': _currentUser!.matricule ?? '',
          'displayName': displayName.trim(),
          'phone': phone.trim(),
          'campus': campus.trim(),
          if (photoURL != null) 'photoURL': photoURL,
          if (hasSync) 'syncToken': _syncToken,
        },
      );
      if (res['success'] == true && res['user'] is Map) {
        final updated = UserProfile.fromJson(Map<String, dynamic>.from(res['user']));
        await _persistSession(user: updated);
        return {'success': true, 'user': updated};
      }
      return {
        'success': false,
        'message': (res['error'] ?? 'Mise à jour impossible.').toString(),
      };
    } catch (_) {
      return {'success': false, 'message': 'Erreur réseau.'};
    }
  }

  Future<void> updateUser(UserProfile updated) async {
    await _persistSession(user: updated);
  }

  Future<void> logout() async {
    _currentUser = null;
    _syncToken = null;
    _adminToken = null;
    _fbIdToken = null;
    _isGoogleAuthLoading = false;
    _googleAuthError = null;
    api.adminToken = null;
    api.fbIdToken = null;
    await _secureStorage.deleteAll();
    notifyListeners();
  }

  @override
  void dispose() {
    _deepLinkSub?.cancel();
    super.dispose();
  }
}
