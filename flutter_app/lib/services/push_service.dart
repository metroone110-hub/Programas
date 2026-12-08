import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/models.dart';
import 'api_client.dart';
import 'auth_service.dart';

class ProgramasFirebaseConfig {
  static const FirebaseOptions androidOptions = FirebaseOptions(
    apiKey: 'AIzaSyAwxZhgcBaVbCaKTcqHo2V4ihZpnaQ6SDQ',
    appId: '1:648760950612:web:a9bb135ea608b2d65e92c1',
    messagingSenderId: '648760950612',
    projectId: 'gen-lang-client-0578572037',
    authDomain: 'gen-lang-client-0578572037.firebaseapp.com',
    storageBucket: 'gen-lang-client-0578572037.firebasestorage.app',
  );
}

@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  try {
    if (Firebase.apps.isEmpty) {
      await Firebase.initializeApp(options: ProgramasFirebaseConfig.androidOptions);
    }
  } catch (_) {}
}

class PushService extends ChangeNotifier {
  static const String _storageKey = 'programas_notifications_v2';
  static const String _clearedBeforeKey = 'programas_notifications_cleared_ms_v2';
  static const String _baselineSyncedKey = 'programas_notifications_baseline_v2';
  static const MethodChannel _notifChannel = MethodChannel('ci.crouk.programas/notifications');

  final ApiClient api;
  final AuthService authService;

  List<AppNotificationItem> _items = [];
  int _clearedBeforeMs = 0;
  bool _baselineSynced = false;
  bool _permissionGranted = false;
  bool _fcmReady = false;
  String? _fcmToken;
  String? _lastRegisteredSignature;
  bool _syncing = false;
  bool _disposed = false;

  Timer? _pollTimer;
  StreamSubscription<String>? _tokenRefreshSub;
  StreamSubscription<RemoteMessage>? _onMessageSub;
  StreamSubscription<RemoteMessage>? _onOpenedSub;

  // WebSocket public temps réel pour livraison instantanée même sans Play Services
  WebSocket? _ws;
  StreamSubscription? _wsSub;
  Timer? _wsPingTimer;
  Timer? _wsReconnectTimer;
  int _wsAttempts = 0;

  void Function(String url)? onNavigateUrl;

  PushService(this.api, this.authService) {
    authService.addListener(_onAuthChanged);
    unawaited(_bootstrap());
  }

  List<AppNotificationItem> get notifications => List.unmodifiable(_items);
  int get unreadCount => _items.where((n) => !n.read).length;
  bool get permissionGranted => _permissionGranted;
  bool get fcmReady => _fcmReady;
  String? get fcmToken => _fcmToken;
  bool get isSyncing => _syncing;

  static Future<void> initializeFirebaseSafe() async {
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(options: ProgramasFirebaseConfig.androidOptions);
      }
      FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
    } catch (e) {
      debugPrint('Firebase init safe catch: $e');
    }
  }

  Future<void> _bootstrap() async {
    await _loadLocalState();
    await _setupFcm();
    _startInboxPolling();
    _connectPublicSocket();
    await syncInbox(allowBanner: false);
  }

  void _onAuthChanged() {
    if (_disposed) return;
    if (_fcmToken != null && _fcmToken!.isNotEmpty) {
      unawaited(_registerTokenWithServer(_fcmToken!));
    }
  }

  Future<void> _loadLocalState() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      _clearedBeforeMs = prefs.getInt(_clearedBeforeKey) ?? 0;
      _baselineSynced = prefs.getBool(_baselineSyncedKey) ?? false;
      final raw = prefs.getString(_storageKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is List) {
          _items = decoded
              .whereType<Map>()
              .map((e) => AppNotificationItem.fromJson(Map<String, dynamic>.from(e)))
              .toList()
            ..sort((a, b) => b.timestampMs.compareTo(a.timestampMs));
          if (!_baselineSynced && _items.isNotEmpty) {
            _baselineSynced = true;
          }
          notifyListeners();
        }
      }
    } catch (e) {
      debugPrint('Load notifications error: $e');
    }
  }

  Future<void> _saveLocalState() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _storageKey,
        jsonEncode(_items.take(40).map((e) => e.toJson()).toList()),
      );
      await prefs.setInt(_clearedBeforeKey, _clearedBeforeMs);
      await prefs.setBool(_baselineSyncedKey, _baselineSynced);
    } catch (_) {}
  }

  Future<void> _setupFcm() async {
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(options: ProgramasFirebaseConfig.androidOptions);
      }
      final messaging = FirebaseMessaging.instance;
      final settings = await messaging.requestPermission(
        alert: true,
        badge: true,
        sound: true,
        provisional: false,
      );
      _permissionGranted =
          settings.authorizationStatus == AuthorizationStatus.authorized ||
          settings.authorizationStatus == AuthorizationStatus.provisional;

      try {
        final nativeGranted = await _notifChannel.invokeMethod<bool>('requestPermission');
        if (nativeGranted == true) _permissionGranted = true;
      } catch (_) {}

      await messaging.setForegroundNotificationPresentationOptions(
        alert: true,
        badge: true,
        sound: true,
      );

      final token = await messaging.getToken();
      if (token != null && token.trim().isNotEmpty) {
        _fcmToken = token.trim();
        _fcmReady = true;
        await _registerTokenWithServer(_fcmToken!);
      }

      _tokenRefreshSub?.cancel();
      _tokenRefreshSub = messaging.onTokenRefresh.listen((nextToken) {
        final clean = nextToken.trim();
        if (clean.isNotEmpty) {
          _fcmToken = clean;
          _fcmReady = true;
          unawaited(_registerTokenWithServer(clean));
          notifyListeners();
        }
      });

      _onMessageSub?.cancel();
      _onMessageSub = FirebaseMessaging.onMessage.listen((msg) {
        unawaited(_handleIncomingRemoteMessage(msg, showBanner: true));
      });

      _onOpenedSub?.cancel();
      _onOpenedSub = FirebaseMessaging.onMessageOpenedApp.listen((msg) {
        unawaited(_handleOpenedRemoteMessage(msg));
      });

      final initialMsg = await messaging.getInitialMessage();
      if (initialMsg != null) {
        unawaited(_handleOpenedRemoteMessage(initialMsg));
      }
      notifyListeners();
    } catch (e) {
      debugPrint('FCM setup fallback (inbox sync stays active): $e');
      try {
        final nativeGranted = await _notifChannel.invokeMethod<bool>('requestPermission');
        _permissionGranted = nativeGranted == true;
      } catch (_) {}
      notifyListeners();
    }
  }

  Future<bool> requestEnableNotifications() async {
    bool granted = false;
    try {
      final nativeGranted = await _notifChannel.invokeMethod<bool>('requestPermission');
      granted = nativeGranted == true;
    } catch (_) {}
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(options: ProgramasFirebaseConfig.androidOptions);
      }
      final settings = await FirebaseMessaging.instance.requestPermission(
        alert: true,
        badge: true,
        sound: true,
      );
      granted = granted ||
          settings.authorizationStatus == AuthorizationStatus.authorized ||
          settings.authorizationStatus == AuthorizationStatus.provisional;
      if (_fcmToken == null || _fcmToken!.isEmpty) {
        final token = await FirebaseMessaging.instance.getToken();
        if (token != null && token.trim().isNotEmpty) {
          _fcmToken = token.trim();
          _fcmReady = true;
          await _registerTokenWithServer(_fcmToken!);
        }
      }
    } catch (_) {}
    _permissionGranted = granted;
    notifyListeners();
    return granted;
  }

  Future<void> _registerTokenWithServer(String token) async {
    final user = authService.currentUser;
    final uid = user?.uid ?? '';
    final mat = user?.matricule ?? '';
    final sig = '$token|$uid|$mat';
    if (_lastRegisteredSignature == sig) return;
    try {
      final res = await api.postJson(
        '/api/push/register',
        body: {
          'fcmToken': token,
          'platform': 'android',
          'standalone': true,
          if (uid.isNotEmpty) 'uid': uid,
          if (mat.isNotEmpty) 'matricule': mat,
          if ((user?.displayName ?? '').isNotEmpty) 'displayName': user!.displayName,
        },
      );
      if (res['success'] == true) {
        _lastRegisteredSignature = sig;
      }
    } catch (_) {}
  }

  Future<void> _handleIncomingRemoteMessage(
    RemoteMessage msg, {
    required bool showBanner,
  }) async {
    final data = msg.data;
    final title = (msg.notification?.title ?? data['title'] ?? 'Programas CROU-K').toString().trim();
    final body = (msg.notification?.body ?? data['body'] ?? '').toString().trim();
    if (title.isEmpty && body.isEmpty) return;

    final rawTs = int.tryParse((data['timestamp'] ?? data['timestampMs'] ?? '').toString());
    final tsMs = rawTs ?? msg.sentTime?.millisecondsSinceEpoch ?? DateTime.now().millisecondsSinceEpoch;
    final id = (data['notifId'] ?? msg.messageId ?? 'fcm_$tsMs').toString();
    final url = (data['url'] ?? '/').toString();

    final item = AppNotificationItem(
      id: id,
      title: title.isNotEmpty ? title : 'Programas CROU-K',
      body: body,
      url: url,
      timestampLabel: AppNotificationItem.formatTimestampLabel(tsMs),
      timestampMs: tsMs,
      read: false,
      source: 'fcm',
    );
    final inserted = _upsertNotification(item);
    if (inserted) {
      await _saveLocalState();
      notifyListeners();
      if (showBanner) {
        await _showNativeBanner(item.title, item.body, item.id.hashCode & 0x7FFFFFFF);
      }
    }
  }

  Future<void> _handleOpenedRemoteMessage(RemoteMessage msg) async {
    await _handleIncomingRemoteMessage(msg, showBanner: false);
    final url = (msg.data['url'] ?? '/').toString();
    await markAllRead();
    if (url.isNotEmpty && url != '/') {
      onNavigateUrl?.call(url);
    }
  }

  bool _upsertNotification(AppNotificationItem item) {
    if (item.timestampMs > 0 && item.timestampMs <= _clearedBeforeMs) {
      return false;
    }
    final existingIdx = _items.indexWhere((e) =>
        e.id == item.id ||
        (e.title == item.title &&
            e.body == item.body &&
            (e.timestampMs - item.timestampMs).abs() < 120000));
    if (existingIdx >= 0) {
      return false;
    }
    _items = [item, ..._items]
      ..sort((a, b) => b.timestampMs.compareTo(a.timestampMs));
    if (_items.length > 40) {
      _items = _items.take(40).toList();
    }
    return true;
  }

  Future<void> _showNativeBanner(String title, String body, int idInt) async {
    try {
      await _notifChannel.invokeMethod('showNotification', {
        'title': title,
        'body': body,
        'idInt': idInt,
      });
    } catch (_) {}
  }

  void _startInboxPolling() {
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 25), (_) {
      if (!_disposed) {
        unawaited(syncInbox(allowBanner: true));
      }
    });
  }

  Future<void> syncInbox({bool allowBanner = true}) async {
    if (_disposed || _syncing) return;
    _syncing = true;
    notifyListeners();
    try {
      final res = await api.getJson('/api/push/inbox');
      final rawList = res['notifications'];
      if (rawList is List) {
        final bool isInitialBaseline = !_baselineSynced;
        final List<AppNotificationItem> newlyArrived = [];
        final int nowMs = DateTime.now().millisecondsSinceEpoch;

        for (final raw in rawList) {
          if (raw is! Map) continue;
          final map = Map<String, dynamic>.from(raw);
          var item = AppNotificationItem.fromJson(map);
          if (isInitialBaseline) {
            final ageMs = nowMs - item.timestampMs;
            // Sur le tout premier chargement, on marque comme lues les vieilles campagnes (> 24h)
            if (ageMs > 86400000) {
              item = item.copyWith(read: true);
            }
          }
          if (_upsertNotification(item)) {
            newlyArrived.add(item);
          }
        }

        _baselineSynced = true;
        if (newlyArrived.isNotEmpty) {
          await _saveLocalState();
          if (allowBanner && !isInitialBaseline && !authService.isAdmin) {
            final newest = newlyArrived.first;
            await _showNativeBanner(
              newest.title,
              newest.body,
              newest.id.hashCode & 0x7FFFFFFF,
            );
          }
        } else if (isInitialBaseline) {
          await _saveLocalState();
        }
      }
    } catch (_) {} finally {
      _syncing = false;
      if (!_disposed) notifyListeners();
    }
  }

  void _connectPublicSocket() {
    if (_disposed || _ws != null) return;
    unawaited(_openSocket());
  }

  Future<void> _openSocket() async {
    if (_disposed) return;
    try {
      final baseUri = Uri.parse(ApiClient.baseUrl);
      final wsScheme = baseUri.scheme == 'https' ? 'wss' : 'ws';
      final wsUri = baseUri.replace(
        scheme: wsScheme,
        path: '/api/live/ws',
        queryParameters: {'scope': 'public'},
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
      _wsAttempts = 0;
      _wsPingTimer?.cancel();
      _wsPingTimer = Timer.periodic(const Duration(seconds: 25), (_) {
        try {
          _ws?.add(jsonEncode({'type': 'ping'}));
        } catch (_) {}
      });

      _wsSub?.cancel();
      _wsSub = socket.listen(
        (raw) {
          try {
            final decoded = jsonDecode(raw.toString());
            if (decoded is! Map) return;
            if (decoded['type'] == 'event' &&
                decoded['event'] == 'push:new' &&
                decoded['payload'] is Map) {
              final payload = Map<String, dynamic>.from(decoded['payload']);
              final item = AppNotificationItem.fromJson(payload);
              final added = _upsertNotification(item);
              if (added) {
                unawaited(_saveLocalState());
                notifyListeners();
                if (!authService.isAdmin) {
                  unawaited(_showNativeBanner(
                    item.title,
                    item.body,
                    item.id.hashCode & 0x7FFFFFFF,
                  ));
                }
              }
            }
          } catch (_) {}
        },
        onError: (_) => _onSocketClosed(),
        onDone: _onSocketClosed,
        cancelOnError: true,
      );
    } catch (_) {
      _onSocketClosed();
    }
  }

  void _onSocketClosed() {
    _wsPingTimer?.cancel();
    _wsPingTimer = null;
    _wsSub?.cancel();
    _wsSub = null;
    _ws = null;
    if (_disposed) return;
    _wsReconnectTimer?.cancel();
    final sec = _wsAttempts < 2 ? 4 : (_wsAttempts < 5 ? 10 : 25);
    _wsAttempts++;
    _wsReconnectTimer = Timer(Duration(seconds: sec), _connectPublicSocket);
  }

  Future<void> markAllRead() async {
    if (_items.every((n) => n.read)) return;
    _items = _items.map((n) => n.copyWith(read: true)).toList();
    await _saveLocalState();
    notifyListeners();
  }

  Future<void> clearAll() async {
    _clearedBeforeMs = DateTime.now().millisecondsSinceEpoch;
    _items = [];
    await _saveLocalState();
    notifyListeners();
  }

  // ==================== ADMIN PUSH STUDIO (FCM V1) ====================

  Future<PushAdminStats> fetchPushAdminStats({bool force = false}) async {
    final res = await api.getJson(
      '/api/push/stats${force ? '?force=1' : ''}',
      useAdminAuth: true,
    );
    if (res['success'] != true) {
      throw Exception(
        (res['error'] ?? res['message'] ?? 'Impossible de charger les statistiques push.')
            .toString(),
      );
    }
    return PushAdminStats.fromJson(res);
  }

  Future<bool> updateAutoDailyConfig(bool enabled) async {
    final res = await api.postJson(
      '/api/push/config',
      body: {'autoDailyEnabled': enabled},
      useAdminAuth: true,
    );
    if (res['success'] != true) {
      throw Exception(
        (res['error'] ?? res['message'] ?? 'Erreur mise à jour config push.')
            .toString(),
      );
    }
    return res['autoDailyEnabled'] != false;
  }

  Future<PushBroadcastResult> broadcastPush({
    required String title,
    required String body,
    String url = '/',
  }) async {
    final res = await api.postJson(
      '/api/push/broadcast',
      body: {
        'title': title.trim(),
        'body': body.trim(),
        'url': url.startsWith('/') ? url : '/',
      },
      useAdminAuth: true,
    );
    if (res['success'] != true) {
      throw Exception(
        (res['error'] ?? res['message'] ?? "Erreur lors de l'envoi groupé FCM V1.")
            .toString(),
      );
    }
    return PushBroadcastResult.fromJson(res);
  }

  @override
  void dispose() {
    _disposed = true;
    authService.removeListener(_onAuthChanged);
    _pollTimer?.cancel();
    _wsPingTimer?.cancel();
    _wsReconnectTimer?.cancel();
    _wsSub?.cancel();
    try {
      _ws?.close(1000, 'Disposed');
    } catch (_) {}
    _tokenRefreshSub?.cancel();
    _onMessageSub?.cancel();
    _onOpenedSub?.cancel();
    super.dispose();
  }
}
