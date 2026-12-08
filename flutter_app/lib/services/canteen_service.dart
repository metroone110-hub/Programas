import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../models/models.dart';
import 'api_client.dart';
import 'auth_service.dart';

class CanteenService extends ChangeNotifier {
  static const String _cachedDishesKey = 'programas_cached_dishes_v1';
  static const String _radarSessionKey = 'programas_radar_session_v1';
  static const String _cachedWeatherPrefix = 'programas_weather_cache_v3_';
  static const int _weatherTtlMs = 10 * 60 * 1000;

  final ApiClient api;
  final AuthService authService;

  List<Canteen> _canteens = [
    const Canteen(
      id: 'resto-upgc-1',
      name: 'Resto U 1 - Restaurant CROU-K (UPGC)',
      campus: 'Campus UPGC Korhogo',
      crowdLevel: 'faible',
      waitingTimeMinutes: 5,
      address: 'C98G+XXW, Campus UPGC Korhogo',
    ),
  ];

  Canteen _selectedCanteen = const Canteen(
    id: 'resto-upgc-1',
    name: 'Resto U 1 - Restaurant CROU-K (UPGC)',
    campus: 'Campus UPGC Korhogo',
    crowdLevel: 'faible',
    waitingTimeMinutes: 5,
    address: 'C98G+XXW, Campus UPGC Korhogo',
  );

  List<Dish> _dishes = [];
  Map<String, DishRatingSummary> _ratings = {};
  QueueRadarSnapshot? _radarSnapshot;
  List<QueueRadarSnapshot> _allSummaries = [];
  LiveWeatherData? _weather;
  bool _isRefreshingWeather = false;
  MysterySeason? _mysterySeason;
  int? _myMysteryVoteSlot;
  final List<CartItem> _cart = [];
  bool _isLoading = false;
  bool _isOffline = false;
  String? _lastError;
  Timer? _offlineRetryTimer;
  String? _radarSessionId;
  WebSocket? _radarWs;
  StreamSubscription<dynamic>? _radarWsSub;
  Timer? _radarPingTimer;
  Timer? _radarPollTimer;
  String? _activeRadarCanteenId;

  CanteenService(this.api, this.authService) {
    _restoreCachedDishes();
  }

  List<Canteen> get canteens => _canteens;
  Canteen get selectedCanteen => _selectedCanteen;
  List<Dish> get dishes => _dishes;
  Map<String, DishRatingSummary> get ratings => _ratings;
  QueueRadarSnapshot? get radarSnapshot => _radarSnapshot;
  List<QueueRadarSnapshot> get allSummaries => _allSummaries;
  LiveWeatherData? get weather => _weather;
  bool get isRefreshingWeather => _isRefreshingWeather;
  MysterySeason? get mysterySeason => _mysterySeason;
  int? get myMysteryVoteSlot => _myMysteryVoteSlot;
  List<CartItem> get cartItems => List.unmodifiable(_cart);
  int get cartCount => _cart.fold<int>(0, (s, i) => s + i.quantity);
  bool get isLoading => _isLoading;
  bool get isOffline => _isOffline;
  String? get lastError => _lastError;

  void _setOffline(bool offline) {
    if (_isOffline == offline) return;
    _isOffline = offline;
    if (offline) {
      _offlineRetryTimer?.cancel();
      _offlineRetryTimer = Timer.periodic(const Duration(seconds: 15), (_) {
        if (!_isLoading && _isOffline) {
          unawaited(refreshAll());
        }
      });
    } else {
      _offlineRetryTimer?.cancel();
      _offlineRetryTimer = null;
    }
    notifyListeners();
  }

  Future<void> _restoreCachedDishes() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_cachedDishesKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw) as List<dynamic>;
        _dishes = decoded
            .whereType<Map>()
            .map((e) => Dish.fromJson(Map<String, dynamic>.from(e)))
            .toList();
      }
      final weatherRaw = prefs.getString('$_cachedWeatherPrefix${_selectedCanteen.id}');
      if (weatherRaw != null && weatherRaw.isNotEmpty) {
        _weather = LiveWeatherData.fromJson(Map<String, dynamic>.from(jsonDecode(weatherRaw)));
      }
      notifyListeners();
    } catch (_) {}
    refreshAll();
  }

  Future<void> refreshAll() async {
    _isLoading = true;
    _lastError = null;
    notifyListeners();

    await Future.wait([
      fetchCanteens(),
      fetchDishes(),
      fetchRatings(),
      fetchQueueRadar(_selectedCanteen.id),
      fetchAllCanteensRadarSummary(),
      fetchWeather(),
      fetchMysterySeason(),
    ]);

    _isLoading = false;
    notifyListeners();
  }

  // --- Panier CROU ---

  void addToCart(Dish dish, {int quantity = 1}) {
    final idx = _cart.indexWhere((e) => e.dish.id == dish.id);
    if (idx >= 0) {
      _cart[idx] = _cart[idx].copyWith(quantity: _cart[idx].quantity + quantity);
    } else {
      _cart.add(CartItem(dish: dish, quantity: quantity));
    }
    notifyListeners();
  }

  void updateCartQuantity(String dishId, int quantity) {
    final idx = _cart.indexWhere((e) => e.dish.id == dishId);
    if (idx < 0) return;
    if (quantity <= 0) {
      _cart.removeAt(idx);
    } else {
      _cart[idx] = _cart[idx].copyWith(quantity: quantity.clamp(1, 50));
    }
    notifyListeners();
  }

  void removeFromCart(String dishId) {
    _cart.removeWhere((e) => e.dish.id == dishId);
    notifyListeners();
  }

  void removeUnavailableFromCart() {
    _cart.removeWhere((e) {
      final liveDish = _dishes.where((d) => d.id == e.dish.id).firstOrNull;
      return !(liveDish?.isAvailable ?? e.dish.isAvailable);
    });
    notifyListeners();
  }

  void clearCart() {
    _cart.clear();
    notifyListeners();
  }

  // --- Canteens, Dishes, Radar ---

  Future<void> fetchCanteens() async {
    try {
      final res = await api.getJson('/api/canteens');
      _setOffline(false);
      if (res['success'] == true && res['canteens'] is List) {
        final list = (res['canteens'] as List<dynamic>)
            .whereType<Map>()
            .map((e) => Canteen.fromJson(Map<String, dynamic>.from(e)))
            .toList();
        if (list.isNotEmpty) {
          _canteens = list;
          final matched = list.where((c) => c.id == _selectedCanteen.id);
          _selectedCanteen = matched.isNotEmpty ? matched.first : list.first;
        }
      }
    } catch (_) {
      _setOffline(true);
    }
  }

  Future<void> fetchDishes() async {
    try {
      final res = await api.getJson('/api/dishes');
      _setOffline(false);
      if (res['success'] == true && res['dishes'] is List) {
        final rawList = res['dishes'] as List<dynamic>;
        _dishes = rawList
            .whereType<Map>()
            .map((e) => Dish.fromJson(Map<String, dynamic>.from(e)))
            .toList();
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString(_cachedDishesKey, jsonEncode(rawList));
      } else {
        _lastError = res['error']?.toString();
      }
    } catch (_) {
      _lastError = 'Impossible de charger le menu en ligne.';
      _setOffline(true);
    }
  }

  Future<void> fetchRatings() async {
    try {
      final res = await api.getJson('/api/dishes/ratings');
      if (res['success'] == true && res['ratings'] is Map) {
        final map = <String, DishRatingSummary>{};
        (res['ratings'] as Map).forEach((k, v) {
          if (v is Map) {
            map[k.toString()] = DishRatingSummary.fromJson(Map<String, dynamic>.from(v));
          }
        });
        _ratings = map;
      }
    } catch (_) {}
  }

  Future<void> fetchQueueRadar([String? canteenId]) async {
    final cid = canteenId ?? _selectedCanteen.id;
    try {
      final res = await api.getJson('/api/queue/live?canteenId=${Uri.encodeComponent(cid)}');
      _setOffline(false);
      if (res['success'] == true && res['snapshot'] is Map) {
        _radarSnapshot = QueueRadarSnapshot.fromJson(
          Map<String, dynamic>.from(res['snapshot']),
        );
      } else if (res['canteenId'] != null) {
        _radarSnapshot = QueueRadarSnapshot.fromJson(res);
      }
    } catch (_) {
      _setOffline(true);
    }
  }

  Future<void> fetchAllCanteensRadarSummary() async {
    try {
      final res = await api.getJson('/api/queue/summary');
      if (res['summaries'] is List) {
        _allSummaries = (res['summaries'] as List<dynamic>)
            .whereType<Map>()
            .map((e) => QueueRadarSnapshot.fromJson(Map<String, dynamic>.from(e)))
            .toList();
        notifyListeners();
      }
    } catch (_) {}
  }

  Future<String> _getOrCreateRadarSessionId() async {
    if (_radarSessionId != null && _radarSessionId!.length >= 12) {
      return _radarSessionId!;
    }
    try {
      final prefs = await SharedPreferences.getInstance();
      final existing = prefs.getString(_radarSessionKey);
      if (existing != null && existing.length >= 12) {
        _radarSessionId = existing;
        return existing;
      }
      final rng = math.Random.secure();
      final hex = List.generate(16, (_) => rng.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
      final created = 'apk_$hex';
      await prefs.setString(_radarSessionKey, created);
      _radarSessionId = created;
      return created;
    } catch (_) {
      final fallback = 'apk_${DateTime.now().millisecondsSinceEpoch}';
      _radarSessionId = fallback;
      return fallback;
    }
  }

  Future<Map<String, dynamic>> sendQueueHeartbeat({
    required String canteenId,
    required double lat,
    required double lng,
    required double accuracy,
    double? heading,
  }) async {
    try {
      final sessionId = await _getOrCreateRadarSessionId();
      final res = await api.postJson(
        '/api/queue/heartbeat',
        body: {
          'canteenId': canteenId,
          'sessionId': sessionId,
          'lat': lat,
          'lng': lng,
          'accuracy': accuracy,
          if (heading != null && heading.isFinite) 'heading': heading,
        },
      );
      if (res['snapshot'] is Map) {
        _radarSnapshot = QueueRadarSnapshot.fromJson(
          Map<String, dynamic>.from(res['snapshot']),
        );
        notifyListeners();
      }
      return res;
    } catch (_) {
      return {'ok': false, 'insideCircle': false, 'error': 'Connexion radar indisponible.'};
    }
  }

  Future<void> leaveQueueRadar(String canteenId) async {
    try {
      final sessionId = await _getOrCreateRadarSessionId();
      final res = await api.postJson(
        '/api/queue/leave',
        body: {'canteenId': canteenId, 'sessionId': sessionId},
      );
      if (res['snapshot'] is Map) {
        _radarSnapshot = QueueRadarSnapshot.fromJson(
          Map<String, dynamic>.from(res['snapshot']),
        );
        notifyListeners();
      }
    } catch (_) {}
  }

  void startRadarLive(String canteenId) {
    if (_activeRadarCanteenId == canteenId && (_radarWs != null || _radarPollTimer != null)) {
      return;
    }
    stopRadarLive();
    _activeRadarCanteenId = canteenId;
    unawaited(fetchQueueRadar(canteenId).then((_) => notifyListeners()));
    unawaited(fetchAllCanteensRadarSummary());
    _connectRadarWs(canteenId);
    _radarPollTimer = Timer.periodic(const Duration(seconds: 7), (_) {
      if (_radarWs == null) {
        unawaited(fetchQueueRadar(canteenId).then((_) => notifyListeners()));
      }
    });
  }

  Future<void> _connectRadarWs(String canteenId) async {
    try {
      final base = Uri.parse(ApiClient.baseUrl);
      final wsUri = base.replace(
        scheme: base.scheme == 'https' ? 'wss' : 'ws',
        path: '/api/queue/ws',
        queryParameters: {'canteenId': canteenId},
      );
      final sock = await WebSocket.connect(
        wsUri.toString(),
        headers: {'User-Agent': ApiClient.nativeUserAgent},
      ).timeout(const Duration(seconds: 10));
      if (_activeRadarCanteenId != canteenId) {
        await sock.close(1000, 'Switched');
        return;
      }
      _radarWs = sock;
      _radarPingTimer?.cancel();
      _radarPingTimer = Timer.periodic(const Duration(seconds: 25), (_) {
        try {
          _radarWs?.add(jsonEncode({'type': 'ping'}));
        } catch (_) {}
      });
      _radarWsSub = sock.listen(
        (raw) {
          try {
            final msg = jsonDecode(raw.toString());
            if (msg is Map && msg['type'] == 'snapshot' && msg['data'] is Map) {
              _radarSnapshot = QueueRadarSnapshot.fromJson(
                Map<String, dynamic>.from(msg['data']),
              );
              notifyListeners();
            }
          } catch (_) {}
        },
        onError: (_) {
          _radarWs = null;
        },
        onDone: () {
          _radarWs = null;
          _radarPingTimer?.cancel();
        },
        cancelOnError: true,
      );
    } catch (_) {
      _radarWs = null;
    }
  }

  void stopRadarLive() {
    _activeRadarCanteenId = null;
    _radarPingTimer?.cancel();
    _radarPingTimer = null;
    _radarPollTimer?.cancel();
    _radarPollTimer = null;
    unawaited(_radarWsSub?.cancel());
    _radarWsSub = null;
    try {
      _radarWs?.close(1000, 'Closed');
    } catch (_) {}
    _radarWs = null;
  }

  // --- Jeu Plat Mystère Saisonnier ---

  Future<void> fetchMysterySeason() async {
    try {
      final extraHeaders = <String, String>{};
      if ((authService.syncToken ?? '').isNotEmpty) {
        extraHeaders['X-Sync-Token'] = authService.syncToken!;
      }
      final res = await api.getJson('/api/mystery-game/current', extraHeaders: extraHeaders);
      if (res['success'] == true) {
        if (res['season'] is Map) {
          _mysterySeason = MysterySeason.fromJson(Map<String, dynamic>.from(res['season']));
        } else {
          _mysterySeason = null;
        }
        if (res['myVote'] is Map && res['myVote']['slotIndex'] != null) {
          _myMysteryVoteSlot = (res['myVote']['slotIndex'] as num).toInt();
        } else {
          _myMysteryVoteSlot = null;
        }
      }
    } catch (_) {}
  }

  Future<Map<String, dynamic>> castMysteryVote(int slotIndex) async {
    final season = _mysterySeason;
    final user = authService.currentUser;
    if (season == null || user == null || (authService.syncToken ?? '').isEmpty) {
      return {'success': false, 'error': 'Connectez-vous pour voter.'};
    }
    try {
      final res = await api.postJson('/api/mystery-game/vote', body: {
        'seasonId': season.id,
        'slotIndex': slotIndex,
        'matricule': user.matricule ?? user.uid,
        'syncToken': authService.syncToken,
      });
      if (res['success'] == true) {
        _myMysteryVoteSlot = slotIndex;
        notifyListeners();
      }
      return res;
    } catch (_) {
      return {'success': false, 'error': 'Erreur réseau.'};
    }
  }

  // --- Météo Open-Meteo ---

  static (WeatherConditionKind, String) _mapWmoCode(int code, bool isDay) {
    if (code == 0) return (WeatherConditionKind.clear, isDay ? 'Grand soleil' : 'Nuit claire');
    if (code == 1 || code == 2) {
      return (WeatherConditionKind.partlyCloudy, isDay ? 'Ciel voilé' : 'Nuit peu nuageuse');
    }
    if (code == 3) return (WeatherConditionKind.cloudy, 'Ciel nuageux');
    if (code == 45 || code == 48) return (WeatherConditionKind.fog, 'Brume matinale');
    if ([51, 53, 55, 56, 57].contains(code)) return (WeatherConditionKind.rain, 'Bruine légère');
    if ([61, 63, 66, 80, 81].contains(code)) return (WeatherConditionKind.rain, 'Pluie passagère');
    if ([65, 67, 82].contains(code)) return (WeatherConditionKind.rain, 'Forte pluie');
    if ([95, 96, 99].contains(code)) return (WeatherConditionKind.storm, 'Orage');
    return (WeatherConditionKind.partlyCloudy, 'Temps variable');
  }

  static String _formatDayFr(String dateIso, int index) {
    if (index == 0) return "Aujourd'hui";
    if (index == 1) return 'Demain';
    try {
      final d = DateTime.parse(dateIso);
      const weekdays = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
      return '${weekdays[(d.weekday - 1) % 7]} ${d.day}';
    } catch (_) {
      return dateIso;
    }
  }

  Future<void> fetchWeather({bool forceRefresh = false}) async {
    final cid = _selectedCanteen.id;
    final cacheKey = '$_cachedWeatherPrefix$cid';
    final prefs = await SharedPreferences.getInstance();

    if (!forceRefresh) {
      try {
        final raw = prefs.getString(cacheKey);
        if (raw != null && raw.isNotEmpty) {
          final cached = LiveWeatherData.fromJson(Map<String, dynamic>.from(jsonDecode(raw)));
          if (DateTime.now().millisecondsSinceEpoch - cached.fetchedAtMs < _weatherTtlMs) {
            _weather = cached;
            return;
          }
        }
      } catch (_) {}
    }

    _isRefreshingWeather = true;
    notifyListeners();

    try {
      final url = Uri.parse(
        'https://api.open-meteo.com/v1/forecast'
        '?latitude=${_selectedCanteen.lat}&longitude=${_selectedCanteen.lng}'
        '&current=temperature_2m,apparent_temperature,relative_humidity_2m,is_day,precipitation,rain,weather_code,cloud_cover,wind_speed_10m'
        '&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,cloud_cover,wind_speed_10m,is_day'
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
        '&forecast_days=3&timezone=Africa%2FAbidjan',
      );
      final resp = await http.get(url).timeout(const Duration(seconds: 7));
      if (resp.statusCode == 200) {
        final json = jsonDecode(resp.body) as Map<String, dynamic>;
        final cur = (json['current'] as Map<String, dynamic>?) ?? {};
        final isDay = (cur['is_day'] as num?)?.toInt() == 1;
        final wCode = (cur['weather_code'] as num?)?.toInt() ?? 0;
        final (cond, labelFr) = _mapWmoCode(wCode, isDay);

        // Parse 18h hourly slice starting around now
        final hourly = <HourlyForecastPoint>[];
        final hMap = json['hourly'] as Map<String, dynamic>?;
        if (hMap != null && hMap['time'] is List) {
          final times = (hMap['time'] as List).cast<dynamic>();
          final temps = (hMap['temperature_2m'] as List? ?? []);
          final probs = (hMap['precipitation_probability'] as List? ?? []);
          final precips = (hMap['precipitation'] as List? ?? []);
          final codes = (hMap['weather_code'] as List? ?? []);
          final clouds = (hMap['cloud_cover'] as List? ?? []);
          final winds = (hMap['wind_speed_10m'] as List? ?? []);
          final days = (hMap['is_day'] as List? ?? []);

          final nowHour = DateTime.now().hour;
          int startIdx = 0;
          for (int i = 0; i < times.length && i < 24; i++) {
            final tStr = times[i].toString();
            final hh = int.tryParse(tStr.substring(tStr.length - 5, tStr.length - 3)) ?? 0;
            if (hh >= nowHour) {
              startIdx = i;
              break;
            }
          }

          for (int i = startIdx; i < times.length && hourly.length < 18; i++) {
            final tStr = times[i].toString();
            final hIsDay = i < days.length ? ((days[i] as num?)?.toInt() == 1) : true;
            final hCode = i < codes.length ? ((codes[i] as num?)?.toInt() ?? 0) : 0;
            final (hCond, hLbl) = _mapWmoCode(hCode, hIsDay);
            final hhStr = tStr.length >= 16 ? '${tStr.substring(11, 13)}h' : tStr;
            hourly.add(HourlyForecastPoint(
              timeIso: tStr,
              hourLabel: hourly.isEmpty ? 'Maint.' : hhStr,
              temperatureC: i < temps.length ? ((temps[i] as num?)?.toDouble() ?? 29) : 29,
              precipitationProb: i < probs.length ? ((probs[i] as num?)?.toInt() ?? 0) : 0,
              precipitationMm: i < precips.length ? ((precips[i] as num?)?.toDouble() ?? 0) : 0,
              cloudCoverPct: i < clouds.length ? ((clouds[i] as num?)?.toInt() ?? 0) : 0,
              windSpeedKmh: i < winds.length ? ((winds[i] as num?)?.round() ?? 0) : 0,
              isDay: hIsDay,
              condition: hCond,
              labelFr: hLbl,
            ));
          }
        }

        // Parse 3-day daily forecast
        final daily = <DailyForecastPoint>[];
        final dMap = json['daily'] as Map<String, dynamic>?;
        if (dMap != null && dMap['time'] is List) {
          final dTimes = dMap['time'] as List;
          final dCodes = dMap['weather_code'] as List? ?? [];
          final dMax = dMap['temperature_2m_max'] as List? ?? [];
          final dMin = dMap['temperature_2m_min'] as List? ?? [];
          final dProb = dMap['precipitation_probability_max'] as List? ?? [];
          for (int i = 0; i < dTimes.length && i < 3; i++) {
            final dc = i < dCodes.length ? ((dCodes[i] as num?)?.toInt() ?? 0) : 0;
            final (dCond, dLbl) = _mapWmoCode(dc, true);
            final iso = dTimes[i].toString();
            daily.add(DailyForecastPoint(
              dateIso: iso,
              dayLabel: _formatDayFr(iso, i),
              tempMaxC: i < dMax.length ? ((dMax[i] as num?)?.round() ?? 34) : 34,
              tempMinC: i < dMin.length ? ((dMin[i] as num?)?.round() ?? 22) : 22,
              precipitationProbMax: i < dProb.length ? ((dProb[i] as num?)?.toInt() ?? 0) : 0,
              condition: dCond,
              labelFr: dLbl,
            ));
          }
        }

        final parsed = LiveWeatherData(
          temperatureC: (cur['temperature_2m'] as num?)?.toDouble() ?? 30,
          apparentTemperatureC: (cur['apparent_temperature'] as num?)?.round() ?? 31,
          humidityPct: (cur['relative_humidity_2m'] as num?)?.round() ?? 50,
          windSpeedKmh: (cur['wind_speed_10m'] as num?)?.round() ?? 8,
          cloudCoverPct: (cur['cloud_cover'] as num?)?.round() ?? 20,
          precipitationMm: (cur['precipitation'] as num?)?.toDouble() ??
              (cur['rain'] as num?)?.toDouble() ??
              0.0,
          isDay: isDay,
          weatherCode: wCode,
          condition: cond,
          labelFr: labelFr,
          city: _selectedCanteen.city,
          hourly: hourly,
          daily: daily,
          fetchedAtMs: DateTime.now().millisecondsSinceEpoch,
        );
        _weather = parsed;
        await prefs.setString(cacheKey, jsonEncode(parsed.toJson()));
      }
    } catch (_) {}

    _isRefreshingWeather = false;
    notifyListeners();
  }

  DishRatingSummary? ratingForDish(Dish dish) {
    return _ratings[dish.id] ?? _ratings[dish.name.toLowerCase()];
  }

  Future<Map<String, dynamic>> rateDish({
    required Dish dish,
    required String vote, // 'up' | 'down'
  }) async {
    final res = await api.postJson('/api/dishes/rate', body: {
      'dishId': dish.id,
      'dishName': dish.name,
      'vote': vote,
      'syncToken': authService.syncToken ?? '',
    });
    if (res['success'] == true && res['summary'] is Map) {
      final summary = DishRatingSummary.fromJson(Map<String, dynamic>.from(res['summary']));
      _ratings[summary.dishKey] = summary;
      _ratings[dish.id] = summary;
      notifyListeners();
    }
    return res;
  }

  Future<Map<String, dynamic>> saveDishAdmin({
    required String id,
    required String name,
    required String description,
    required String mealType,
    String imageUrl = '',
    bool isAvailable = true,
  }) async {
    final res = await api.postJson(
      '/api/dishes',
      useAdminAuth: true,
      body: {
        'id': id,
        'name': name,
        'description': description,
        'category': 'plat_principal',
        'price': 200,
        'regularPrice': 500,
        'mealType': mealType,
        'imageUrl': imageUrl,
        'isAvailable': isAvailable,
        'canteenId': 'all',
      },
    );
    if (res['success'] == true) {
      await fetchDishes();
      notifyListeners();
    }
    return res;
  }

  Future<Map<String, dynamic>> deleteDishAdmin(String dishId) async {
    final res = await api.deleteJson(
      '/api/dishes/${Uri.encodeComponent(dishId)}',
      useAdminAuth: true,
    );
    if (res['success'] == true) {
      await fetchDishes();
      notifyListeners();
    }
    return res;
  }

  void selectCanteen(Canteen canteen) {
    final wasLive = _activeRadarCanteenId != null;
    _selectedCanteen = canteen;
    notifyListeners();
    if (wasLive) {
      startRadarLive(canteen.id);
    } else {
      fetchQueueRadar(canteen.id).then((_) => notifyListeners());
    }
    fetchWeather();
  }

  @override
  void dispose() {
    _offlineRetryTimer?.cancel();
    stopRadarLive();
    super.dispose();
  }
}
