import 'dart:math';
import 'package:flutter/foundation.dart';
import '../models/models.dart';
import 'api_client.dart';
import 'auth_service.dart';

class TicketService extends ChangeNotifier {
  final ApiClient api;
  final AuthService authService;

  TicketService(this.api, this.authService);

  List<MealTicket> get tickets => authService.currentUser?.savedTickets ?? const [];

  List<MealTicket> get validTickets =>
      tickets.where((t) => t.status == 'valid').toList();

  List<MealTicket> get usedTickets =>
      tickets.where((t) => t.status == 'used').toList();

  static int computeDexPayAmountFcfa(int quantity) {
    final safeQty = quantity.clamp(1, 50);
    return ((safeQty * 200) / ((1 - 0.015) * (1 - 0.015))).ceil();
  }

  static int computeDexPayFeesFcfa(int quantity) {
    final safeQty = quantity.clamp(1, 50);
    return computeDexPayAmountFcfa(safeQty) - safeQty * 200;
  }

  static String computeEffectiveUnitLabel(int quantity) {
    final safeQty = quantity.clamp(1, 50);
    final unit = computeDexPayAmountFcfa(safeQty) / safeQty;
    if ((unit - unit.round()).abs() < 0.05) return unit.round().toString();
    return unit.toStringAsFixed(1).replaceAll('.', ',');
  }

  Future<Map<String, dynamic>> fetchLiveQr(String ticketNumber) async {
    final user = authService.currentUser;
    if (user == null || authService.syncToken == null) {
      return {'success': false, 'error': 'Session étudiant requise.'};
    }
    return api.postJson(
      '/api/tickets/live-qr',
      body: {
        'ticketNumber': ticketNumber,
        'matricule': user.matricule ?? '',
        'syncToken': authService.syncToken,
      },
    );
  }

  Future<Map<String, dynamic>> createDexPayCheckoutForItems({
    required List<CartItem> items,
    required String paymentMethod, // 'wave' | 'orange' | 'mtn' | 'moov' | 'djamo'
    Canteen? canteen,
    String? turnstileToken,
  }) async {
    final user = authService.currentUser;
    if (user == null) {
      return {'success': false, 'message': 'Utilisateur non connecté.'};
    }
    if (user.isBlocked) {
      return {'success': false, 'message': 'Compte bloqué. Achat impossible.'};
    }
    if (items.isEmpty) {
      return {'success': false, 'message': 'Votre panier est vide.'};
    }

    final cleanTok = turnstileToken?.trim();
    final challengeToken = (cleanTok != null && cleanTok.isNotEmpty)
        ? cleanTok
        : await api.fetchSecurityChallengeToken('recharge');
    if (challengeToken == null) {
      return {
        'success': false,
        'message': 'Impossible d\'obtenir la validation anti-bot du serveur.',
      };
    }

    final totalQty = items.fold<int>(0, (s, i) => s + i.quantity).clamp(1, 50);
    final randSuffix = (Random().nextInt(8999) + 1000).toString();
    final ref = 'CROUK-${DateTime.now().millisecondsSinceEpoch}-$randSuffix';

    final mappedItems = items
        .map((item) => {
              'dishId': item.dish.id,
              'dishName': item.dish.name,
              'quantity': item.quantity,
              'mealType': item.dish.mealType == 'diner' ? 'diner' : 'dejeuner',
              'canteenId': canteen?.id ?? 'resto-upgc-1',
              'canteenName': canteen?.name ?? 'Restaurant Universitaire 1 - Campus UPGC',
            })
        .toList();

    final res = await api.postJson(
      '/api/dexpay/checkout-sessions',
      body: {
        'reference': ref,
        'quantity': totalQty,
        'paymentMethod': paymentMethod,
        'studentMatricule': user.matricule ?? user.uid,
        'firebaseUid': user.uid,
        'studentName': user.displayName,
        'turnstileToken': challengeToken,
        'items': mappedItems,
      },
    );

    final checkoutUrl =
        (res['redirectUrl'] ?? res['checkout_url'] ?? res['payment_url'] ?? '')
            .toString()
            .trim();
    final sessionId = (res['id'] ?? res['reference'] ?? ref).toString().trim();

    if (checkoutUrl.isNotEmpty) {
      return {
        'success': true,
        'sessionId': sessionId,
        'reference': (res['reference'] ?? ref).toString(),
        'checkoutUrl': checkoutUrl,
        'amount': (res['amount'] as num?)?.toInt() ?? computeDexPayAmountFcfa(totalQty),
      };
    }

    return {
      'success': false,
      'message': (res['message'] ?? res['error'] ?? 'Création de la session DexPay impossible.').toString(),
    };
  }

  Future<Map<String, dynamic>> claimPaidItems({
    required String paymentId,
    required String reference,
    required List<CartItem> items,
    Canteen? canteen,
  }) async {
    final user = authService.currentUser;
    if (user == null || authService.syncToken == null) {
      return {'success': false, 'error': 'Session requise.'};
    }
    final mappedItems = items
        .map((item) => {
              'dishId': item.dish.id,
              'dishName': item.dish.name,
              'quantity': item.quantity,
              'mealType': item.dish.mealType == 'diner' ? 'diner' : 'dejeuner',
              'canteenId': canteen?.id ?? 'resto-upgc-1',
              'canteenName': canteen?.name ?? 'Restaurant Universitaire 1 - Campus UPGC',
            })
        .toList();

    final res = await api.postJson(
      '/api/payments/claim',
      body: {
        'paymentId': paymentId,
        'reference': reference,
        'syncToken': authService.syncToken,
        'student': {
          'matricule': user.matricule ?? '',
          'displayName': user.displayName,
        },
        'items': mappedItems,
      },
    );

    if (res['success'] == true) {
      await authService.syncProfile();
      notifyListeners();
    }
    return res;
  }

  Future<Map<String, dynamic>> createDexPayCheckout({
    required Dish dish,
    required int quantity,
    required String paymentMethod,
    Canteen? canteen,
    String? turnstileToken,
  }) =>
      createDexPayCheckoutForItems(
        items: [CartItem(dish: dish, quantity: quantity)],
        paymentMethod: paymentMethod,
        canteen: canteen,
        turnstileToken: turnstileToken,
      );

  Future<Map<String, dynamic>> checkDexPayStatus({
    required String sessionId,
    required String reference,
  }) async {
    return api.getJson(
      '/api/dexpay/checkout-sessions/${Uri.encodeComponent(sessionId)}?reference=${Uri.encodeComponent(reference)}',
    );
  }

  Future<Map<String, dynamic>> claimPaidTickets({
    required String paymentId,
    required String reference,
    required Dish dish,
    required int quantity,
    Canteen? canteen,
  }) =>
      claimPaidItems(
        paymentId: paymentId,
        reference: reference,
        items: [CartItem(dish: dish, quantity: quantity)],
        canteen: canteen,
      );

  Future<Map<String, dynamic>> lookupRecipient(String matricule) async {
    final fbTok = authService.fbIdToken ?? '';
    return api.postJson(
      '/api/student/lookup',
      extraHeaders: fbTok.isNotEmpty ? {'Authorization': 'Bearer $fbTok'} : null,
      body: {
        'matricule': matricule.trim().toUpperCase(),
        if ((authService.syncToken ?? '').isNotEmpty) 'syncToken': authService.syncToken!,
      },
    );
  }

  Future<Map<String, dynamic>> transferTicket({
    required String ticketNumber,
    required String recipientMatricule,
  }) async {
    final user = authService.currentUser;
    if (user == null || authService.syncToken == null) {
      return {'success': false, 'message': 'Utilisateur non connecté.'};
    }
    if (user.isBlocked) {
      return {'success': false, 'message': 'Compte bloqué.'};
    }

    final res = await api.postJson(
      '/api/tickets/transfer',
      body: {
        'ticketNumber': ticketNumber.trim().toUpperCase(),
        'senderMatricule': user.matricule ?? '',
        'senderDisplayName': user.displayName,
        'recipientMatricule': recipientMatricule.trim().toUpperCase(),
        'syncToken': authService.syncToken,
      },
    );

    if (res['success'] == true) {
      await authService.syncProfile();
      notifyListeners();
      return {
        'success': true,
        'recipientName': (res['recipientName'] ?? recipientMatricule).toString(),
        'recipientPhotoURL': res['recipientPhotoURL']?.toString(),
        'recipientMatricule': recipientMatricule.trim().toUpperCase(),
        'message':
            'Ticket $ticketNumber transféré à ${res['recipientName'] ?? recipientMatricule} !',
      };
    }

    return {
      'success': false,
      'message': (res['error'] ?? res['message'] ?? 'Transfert impossible.').toString(),
    };
  }

  Future<Map<String, dynamic>> fetchReceipts() async {
    if (authService.syncToken == null) {
      return {'success': false, 'receipts': <StudentReceipt>[]};
    }
    final res = await api.postJson(
      '/api/student/receipts',
      body: {'syncToken': authService.syncToken},
    );
    if (res['success'] == true) {
      final list = (res['receipts'] as List<dynamic>? ?? const [])
          .whereType<Map>()
          .map((r) => StudentReceipt.fromJson(Map<String, dynamic>.from(r)))
          .toList();
      final summary = res['summary'] is Map
          ? ReceiptsSummary.fromJson(Map<String, dynamic>.from(res['summary']))
          : null;
      return {'success': true, 'receipts': list, 'summary': summary};
    }
    return {'success': false, 'error': res['error']?.toString()};
  }

  Future<Map<String, dynamic>> fetchWalletPass(String ticketNumber) async {
    return api.postJson(
      '/api/tickets/wallet-pass',
      body: {
        'ticketNumber': ticketNumber,
        'syncToken': authService.syncToken ?? '',
      },
    );
  }

  Future<Map<String, dynamic>> sendSupportChat(
    String prompt,
    List<Map<String, String>> history,
  ) async {
    return api.postJson(
      '/api/support/chat',
      body: {'prompt': prompt, 'history': history},
    );
  }

  // --- Opérations Administration CROU ---

  Future<Map<String, dynamic>> validateTicketAtTurnstile({
    String? rawInput,
    String? badgeMatricule,
  }) async {
    return api.postJson(
      '/api/tickets/validate',
      useAdminAuth: true,
      body: {
        if (rawInput != null && rawInput.isNotEmpty) 'rawInput': rawInput,
        if (badgeMatricule != null && badgeMatricule.isNotEmpty)
          'badgeMatricule': badgeMatricule,
      },
    );
  }

  Future<DailyLedger?> fetchAdminLedger() async {
    final res = await api.getJson('/api/admin/ledger', useAdminAuth: true);
    if (res['success'] == true && res['ledger'] is Map) {
      return DailyLedger.fromJson(Map<String, dynamic>.from(res['ledger']));
    }
    return null;
  }

  Future<({DailyLedger? ledger, List<DailyLedger> archives})> fetchAdminLedgerWithArchives() async {
    final res = await api.getJson('/api/admin/ledger?archives=1', useAdminAuth: true);
    DailyLedger? ledger;
    if (res['success'] == true && res['ledger'] is Map) {
      ledger = DailyLedger.fromJson(Map<String, dynamic>.from(res['ledger']));
    }
    final archives = <DailyLedger>[];
    if (res['archives'] is List) {
      for (final item in (res['archives'] as List<dynamic>)) {
        if (item is Map) {
          archives.add(DailyLedger.fromJson(Map<String, dynamic>.from(item)));
        }
      }
    }
    return (ledger: ledger, archives: archives);
  }

  Future<Map<String, dynamic>> registerTurnstileP2pSession({
    required String sessionCode,
    String canteenId = 'resto-upgc-1',
    String canteenName = 'Resto U UPGC Korhogo',
    int targetCount = 10,
    bool strictGeo = true,
    double? adminLat,
    double? adminLng,
    bool active = true,
    bool reset = false,
  }) {
    return api.postJson(
      '/api/turnstile/p2p-session',
      useAdminAuth: true,
      body: {
        'sessionCode': sessionCode,
        'canteenId': canteenId,
        'canteenName': canteenName,
        'targetCount': targetCount,
        'strictGeo': strictGeo,
        if (adminLat != null && adminLng != null) ...{
          'adminLat': adminLat,
          'adminLng': adminLng,
        },
        'active': active,
        if (reset) 'reset': true,
      },
    );
  }

  Future<DailyLedger?> archiveTodayLedger() async {
    final res = await api.postJson(
      '/api/admin/ledger',
      useAdminAuth: true,
      body: {'action': 'archive_today'},
    );
    if (res['success'] == true && res['ledger'] is Map) {
      return DailyLedger.fromJson(Map<String, dynamic>.from(res['ledger']));
    }
    return null;
  }

  Future<List<AdminStudentSummary>> fetchAdminStudents({String query = ''}) async {
    final q = Uri.encodeComponent(query.trim());
    final res = await api.getJson(
      '/api/admin/students?limit=200&q=$q',
      useAdminAuth: true,
    );
    if (res['success'] == true && res['students'] is List) {
      return (res['students'] as List<dynamic>)
          .whereType<Map>()
          .map((e) => AdminStudentSummary.fromJson(Map<String, dynamic>.from(e)))
          .toList();
    }
    return [];
  }

  Future<List<FraudLog>> fetchAdminFraudLogs() async {
    final res = await api.getJson('/api/admin/fraud-logs', useAdminAuth: true);
    if (res['success'] == true && res['logs'] is List) {
      return (res['logs'] as List<dynamic>)
          .whereType<Map>()
          .map((e) => FraudLog.fromJson(Map<String, dynamic>.from(e)))
          .toList();
    }
    return [];
  }

  Future<Map<String, dynamic>> adminStudentAction(Map<String, dynamic> payload) {
    return api.postJson(
      '/api/admin/student-action',
      useAdminAuth: true,
      body: payload,
    );
  }

  Future<({bool success, List<TurnstileP2pSessionInfo> sessions, String? error})>
      fetchActiveTurnstileP2pSessions() async {
    try {
      final headers = <String, String>{};
      final fbTok = authService.fbIdToken;
      if (fbTok != null && fbTok.isNotEmpty) {
        headers['Authorization'] = 'Bearer $fbTok';
      }
      final syncTok = authService.syncToken;
      if (syncTok != null && syncTok.isNotEmpty) {
        headers['X-Sync-Token'] = syncTok;
      }
      final res = await api.getJson(
        '/api/turnstile/p2p-active',
        extraHeaders: headers,
      );
      if (res['success'] == true) {
        final list = (res['sessions'] as List<dynamic>? ?? const [])
            .whereType<Map>()
            .map((e) => TurnstileP2pSessionInfo.fromJson(Map<String, dynamic>.from(e)))
            .where((e) => e.sessionCode.isNotEmpty)
            .toList();
        return (success: true, sessions: list, error: null);
      }
      return (
        success: false,
        sessions: <TurnstileP2pSessionInfo>[],
        error: res['error']?.toString(),
      );
    } catch (_) {
      return (
        success: false,
        sessions: <TurnstileP2pSessionInfo>[],
        error: 'Erreur réseau.',
      );
    }
  }

  Future<Map<String, dynamic>> sendStudentTurnstileP2pTap({
    required String sessionCode,
    double? lat,
    double? lng,
    double? accuracy,
  }) async {
    try {
      final headers = <String, String>{};
      final fbTok = authService.fbIdToken;
      if (fbTok != null && fbTok.isNotEmpty) {
        headers['Authorization'] = 'Bearer $fbTok';
      }
      final syncTok = authService.syncToken;
      final res = await api.postJson(
        '/api/turnstile/p2p-send',
        extraHeaders: headers,
        body: {
          'sessionCode': sessionCode.trim().toUpperCase(),
          if (lat != null && lng != null) ...{
            'lat': lat,
            'lng': lng,
            if (accuracy != null) 'accuracy': accuracy,
          },
          if (syncTok != null && syncTok.isNotEmpty) 'syncToken': syncTok,
        },
      );
      if (res['success'] == true) {
        await authService.syncProfile();
        notifyListeners();
      }
      return res;
    } catch (_) {
      return {'success': false, 'error': 'Erreur réseau.'};
    }
  }

}
