import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'api_client.dart';

/// Synchronisation temps réel Admin (WebSocket Durable Object + rattrapage /api/live/versions)
/// alignée sur `src/services/liveSync.ts` pour que l'APK reflète ventes, validations
/// et Vague de 10 P2P à la seconde près comme la PWA.
class AdminLiveSync {
  final ApiClient api;
  final String? Function() getAdminToken;
  final String? Function()? getFbToken;
  final VoidCallback? onLedgerChanged;
  final VoidCallback? onFraudChanged;
  final VoidCallback? onStudentsChanged;
  final VoidCallback? onDishesChanged;
  final ValueChanged<Map<String, dynamic>>? onWaveUpdate;

  AdminLiveSync({
    required this.api,
    required this.getAdminToken,
    this.getFbToken,
    this.onLedgerChanged,
    this.onFraudChanged,
    this.onStudentsChanged,
    this.onDishesChanged,
    this.onWaveUpdate,
  });

  WebSocket? _ws;
  StreamSubscription<dynamic>? _wsSub;
  Timer? _pingTimer;
  Timer? _reconnectTimer;
  Timer? _pollTimer;

  bool _disposed = false;
  bool _connecting = false;
  bool _connected = false;
  bool _authRejected = false;
  int _reconnectAttempt = 0;

  Map<String, int>? _lastVersions;
  DateTime _lastPollAt = DateTime.fromMillisecondsSinceEpoch(0);

  void start() {
    if (_disposed) return;
    _connectSocket();
    _startPollFallback();
    unawaited(checkVersionsNow(force: true));
  }

  void reconnectIfNeeded() {
    if (_disposed) return;
    if (!_connected && !_connecting && !_authRejected) {
      _reconnectAttempt = 0;
      _connectSocket();
    }
    unawaited(checkVersionsNow(force: true));
  }

  void _startPollFallback() {
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (_disposed) return;
      final minGap = _connected
          ? const Duration(seconds: 15)
          : const Duration(seconds: 5);
      if (DateTime.now().difference(_lastPollAt) >= minGap) {
        unawaited(checkVersionsNow());
      }
    });
  }

  Future<void> checkVersionsNow({bool force = false}) async {
    if (_disposed) return;
    if (!force &&
        DateTime.now().difference(_lastPollAt) < const Duration(seconds: 2)) {
      return;
    }
    _lastPollAt = DateTime.now();
    try {
      final res = await api.getJson('/api/live/versions');
      final rawVersions = res['versions'];
      if (rawVersions is Map) {
        _applyServerVersions(Map<String, dynamic>.from(rawVersions));
      }
    } catch (_) {}
  }

  Future<void> _connectSocket() async {
    if (_disposed || _connecting || _connected || _authRejected) return;
    final adminToken = (getAdminToken() ?? '').trim();
    final fbToken = (getFbToken?.call() ?? '').trim();
    if (adminToken.isEmpty && fbToken.isEmpty) return;

    _connecting = true;
    try {
      final baseUri = Uri.parse(ApiClient.baseUrl);
      final wsScheme = baseUri.scheme == 'https' ? 'wss' : 'ws';
      final wsUri = baseUri.replace(
        scheme: wsScheme,
        path: '/api/live/ws',
        queryParameters: {
          'scope': 'admin',
          if (adminToken.isNotEmpty) 'adminToken': adminToken,
          if (fbToken.isNotEmpty) 'fbToken': fbToken,
        },
      );

      final socket = await WebSocket.connect(
        wsUri.toString(),
        headers: {'User-Agent': ApiClient.nativeUserAgent},
      ).timeout(const Duration(seconds: 10));

      if (_disposed) {
        await socket.close(1000, 'Disposed');
        return;
      }

      _ws = socket;
      _connecting = false;
      _connected = true;
      _reconnectAttempt = 0;

      _pingTimer?.cancel();
      _pingTimer = Timer.periodic(const Duration(seconds: 25), (_) {
        try {
          _ws?.add(jsonEncode({'type': 'ping'}));
        } catch (_) {}
      });

      _wsSub = socket.listen(
        _handleSocketMessage,
        onError: (_) => _handleSocketClosed(),
        onDone: _handleSocketClosed,
        cancelOnError: true,
      );
    } catch (_) {
      _connecting = false;
      _connected = false;
      _scheduleReconnect();
    }
  }

  void _handleSocketMessage(dynamic raw) {
    if (_disposed) return;
    try {
      final decoded = jsonDecode(raw.toString());
      if (decoded is! Map) return;
      final msg = Map<String, dynamic>.from(decoded);

      bool ledgerTriggered = false;
      bool fraudTriggered = false;
      bool studentsTriggered = false;
      bool dishesTriggered = false;

      if (msg['versions'] is Map) {
        final changed =
            _applyServerVersions(Map<String, dynamic>.from(msg['versions']));
        ledgerTriggered = changed.ledger;
        fraudTriggered = changed.fraud;
        studentsTriggered = changed.students;
        dishesTriggered = changed.dishes;
      }

      if (msg['type'] == 'event' && msg['event'] != null) {
        final ev = msg['event'].toString();
        if (ev == 'turnstile:wave-update' && msg['payload'] is Map) {
          onWaveUpdate?.call(Map<String, dynamic>.from(msg['payload']));
        } else if ((ev == 'sale:new' || ev == 'scan:new' || ev == 'ledger:updated') &&
            !ledgerTriggered) {
          onLedgerChanged?.call();
        } else if (ev == 'fraud:new' && !fraudTriggered) {
          onFraudChanged?.call();
        } else if (ev == 'students:updated' && !studentsTriggered) {
          onStudentsChanged?.call();
        } else if ((ev == 'dishes:updated' || ev == 'canteen:updated') &&
            !dishesTriggered) {
          onDishesChanged?.call();
        }
      }
    } catch (_) {}
  }

  ({bool ledger, bool fraud, bool students, bool dishes}) _applyServerVersions(
    Map<String, dynamic> raw,
  ) {
    final next = <String, int>{
      'dishes': (raw['dishes'] as num?)?.toInt() ?? 1,
      'canteens': (raw['canteens'] as num?)?.toInt() ?? 1,
      'ledger': (raw['ledger'] as num?)?.toInt() ?? 1,
      'students': (raw['students'] as num?)?.toInt() ?? 1,
      'fraud': (raw['fraud'] as num?)?.toInt() ?? 1,
    };

    final prev = _lastVersions;
    _lastVersions = next;
    if (prev == null) {
      return (ledger: false, fraud: false, students: false, dishes: false);
    }

    final ledgerChanged = next['ledger']! > prev['ledger']!;
    final fraudChanged = next['fraud']! > prev['fraud']!;
    final studentsChanged = next['students']! > prev['students']!;
    final dishesChanged = next['dishes']! > prev['dishes']! ||
        next['canteens']! > prev['canteens']!;

    if (ledgerChanged) onLedgerChanged?.call();
    if (fraudChanged) onFraudChanged?.call();
    if (studentsChanged) onStudentsChanged?.call();
    if (dishesChanged) onDishesChanged?.call();

    return (
      ledger: ledgerChanged,
      fraud: fraudChanged,
      students: studentsChanged,
      dishes: dishesChanged,
    );
  }

  void _handleSocketClosed() {
    final closeCode = _ws?.closeCode;
    _pingTimer?.cancel();
    _pingTimer = null;
    unawaited(_wsSub?.cancel());
    _wsSub = null;
    _ws = null;
    _connecting = false;
    _connected = false;

    if (_disposed) return;
    if (closeCode == 1008 || closeCode == 4401) {
      _authRejected = true;
      return;
    }
    _scheduleReconnect();
  }

  void _scheduleReconnect() {
    if (_disposed || _authRejected) return;
    _reconnectTimer?.cancel();
    final delaySecs = switch (_reconnectAttempt) {
      0 => 2,
      1 => 4,
      2 => 8,
      _ => 15,
    };
    _reconnectAttempt++;
    _reconnectTimer = Timer(Duration(seconds: delaySecs), _connectSocket);
  }

  void dispose() {
    _disposed = true;
    _pingTimer?.cancel();
    _reconnectTimer?.cancel();
    _pollTimer?.cancel();
    unawaited(_wsSub?.cancel());
    try {
      _ws?.close(1000, 'Admin closed');
    } catch (_) {}
    _ws = null;
  }
}
