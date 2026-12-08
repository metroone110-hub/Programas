import 'dart:convert';
import 'package:http/http.dart' as http;
import 'pin_crypto.dart';

class ApiClient {
  static const String baseUrl = String.fromEnvironment(
    'PROGRAMAS_API_URL',
    defaultValue: 'https://programas-upgc.metroone110.workers.dev',
  );

  static const String nativeUserAgent = 'ProgramasAndroid/2.4.10 (Android; CROU-Korhogo)';
  static const Duration defaultTimeout = Duration(seconds: 22);

  final http.Client _client = http.Client();
  String? adminToken;
  String? fbIdToken;

  Map<String, String> _headers({
    bool includeAdmin = false,
    Map<String, String>? extraHeaders,
  }) {
    final h = <String, String>{
      'Content-Type': 'application/json; charset=utf-8',
      'Accept': 'application/json',
      'User-Agent': nativeUserAgent,
    };
    if (includeAdmin) {
      if (adminToken != null && adminToken!.isNotEmpty) {
        h['X-Admin-Token'] = adminToken!;
      } else if (fbIdToken != null && fbIdToken!.isNotEmpty) {
        h['Authorization'] = 'Bearer ${fbIdToken!}';
      }
    }
    if (extraHeaders != null && extraHeaders.isNotEmpty) {
      h.addAll(extraHeaders);
    }
    return h;
  }

  Future<Map<String, dynamic>> getJson(
    String path, {
    bool useAdminAuth = false,
    Map<String, String>? extraHeaders,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final res = await _client
        .get(
          uri,
          headers: _headers(includeAdmin: useAdminAuth, extraHeaders: extraHeaders),
        )
        .timeout(defaultTimeout);
    return _decodeJsonResponse(res);
  }

  Future<Map<String, dynamic>> postJson(
    String path, {
    Map<String, dynamic>? body,
    bool useAdminAuth = false,
    Map<String, String>? extraHeaders,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final res = await _client
        .post(
          uri,
          headers: _headers(includeAdmin: useAdminAuth, extraHeaders: extraHeaders),
          body: jsonEncode(body ?? const <String, dynamic>{}),
        )
        .timeout(defaultTimeout);
    return _decodeJsonResponse(res);
  }

  Future<Map<String, dynamic>> deleteJson(
    String path, {
    bool useAdminAuth = false,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final res = await _client
        .delete(uri, headers: _headers(includeAdmin: useAdminAuth))
        .timeout(defaultTimeout);
    return _decodeJsonResponse(res);
  }

  Map<String, dynamic> _decodeJsonResponse(http.Response res) {
    Map<String, dynamic> data;
    try {
      final decoded = jsonDecode(utf8.decode(res.bodyBytes));
      if (decoded is Map<String, dynamic>) {
        data = decoded;
      } else {
        data = {'data': decoded};
      }
    } catch (_) {
      data = {
        'success': false,
        'error': 'Réponse serveur inattendue (HTTP ${res.statusCode}).',
      };
    }
    data['_httpStatus'] = res.statusCode;
    return data;
  }

  /// Obtient un jeton anti-bot HMAC vérifié par preuve de calcul SHA-256
  /// sans aucun widget WebView.
  Future<String?> fetchSecurityChallengeToken([String action = 'login']) async {
    try {
      final initData = await getJson('/api/security/challenge?action=${Uri.encodeComponent(action)}');
      if (initData['success'] != true) return null;

      final directToken = initData['token']?.toString();
      if (directToken != null && directToken.startsWith('fbsec.')) {
        return directToken;
      }

      final challenge = initData['challenge']?.toString();
      final difficulty = (initData['difficulty'] as num?)?.toInt();
      if (challenge == null || difficulty == null) return null;

      final powNonce = await CryptoHelper.solvePowChallenge(challenge, difficulty);
      if (powNonce == null) return null;

      final solveData = await postJson(
        '/api/security/challenge',
        body: {
          'action': initData['action'] ?? action,
          'challenge': challenge,
          'powNonce': powNonce,
        },
      );
      final solvedToken = solveData['token']?.toString();
      if (solveData['success'] == true &&
          solvedToken != null &&
          solvedToken.startsWith('fbsec.')) {
        return solvedToken;
      }
      return null;
    } catch (_) {
      return null;
    }
  }
}
