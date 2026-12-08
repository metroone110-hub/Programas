class UserProfile {
  final String uid;
  final String? matricule;
  final String displayName;
  final String? email;
  final String? phone;
  final String? campus;
  final String? university;
  final String? photoURL;
  final String role; // 'student' | 'admin'
  final int balance;
  final List<MealTicket> savedTickets;
  final bool isBlocked;
  final String? blockedReason;
  final String? blockedAt;
  final String? pinSalt;
  final String? pinHash;
  final int pinFails;

  const UserProfile({
    required this.uid,
    this.matricule,
    required this.displayName,
    this.email,
    this.phone,
    this.campus,
    this.university,
    this.photoURL,
    this.role = 'student',
    this.balance = 0,
    this.savedTickets = const [],
    this.isBlocked = false,
    this.blockedReason,
    this.blockedAt,
    this.pinSalt,
    this.pinHash,
    this.pinFails = 0,
  });

  bool get hasPin =>
      pinSalt != null &&
      pinSalt!.isNotEmpty &&
      pinHash != null &&
      pinHash!.isNotEmpty;

  factory UserProfile.fromJson(Map<String, dynamic> json) {
    final rawTickets = json['savedTickets'] as List<dynamic>? ?? const [];
    return UserProfile(
      uid: (json['uid'] ?? json['firebaseUid'] ?? json['matricule'] ?? '').toString(),
      matricule: json['matricule']?.toString(),
      displayName: (json['displayName'] ?? 'Étudiant UPGC').toString(),
      email: json['email']?.toString(),
      phone: json['phone']?.toString(),
      campus: json['campus']?.toString() ?? 'Campus UPGC Korhogo',
      university: json['university']?.toString() ?? 'Université Peleforo Gon Coulibaly (UPGC)',
      photoURL: json['photoURL']?.toString(),
      role: (json['role'] ?? 'student').toString(),
      balance: (json['balance'] as num?)?.toInt() ?? 0,
      savedTickets: rawTickets
          .whereType<Map>()
          .map((t) => MealTicket.fromJson(Map<String, dynamic>.from(t)))
          .toList(),
      isBlocked: json['isBlocked'] == true,
      blockedReason: json['blockedReason']?.toString(),
      blockedAt: json['blockedAt']?.toString(),
      pinSalt: json['pinSalt']?.toString(),
      pinHash: json['pinHash']?.toString(),
      pinFails: (json['pinFails'] as num?)?.toInt() ?? 0,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'uid': uid,
      'matricule': matricule,
      'displayName': displayName,
      'email': email,
      'phone': phone,
      'campus': campus,
      'university': university,
      'photoURL': photoURL,
      'role': role,
      'balance': balance,
      'savedTickets': savedTickets.map((t) => t.toJson()).toList(),
      'isBlocked': isBlocked,
      'blockedReason': blockedReason,
      'blockedAt': blockedAt,
      'pinSalt': pinSalt,
      'pinHash': pinHash,
      'pinFails': pinFails,
    };
  }

  UserProfile copyWith({
    String? uid,
    String? matricule,
    String? displayName,
    String? email,
    String? phone,
    String? campus,
    String? university,
    String? photoURL,
    String? role,
    int? balance,
    List<MealTicket>? savedTickets,
    bool? isBlocked,
    String? blockedReason,
    String? blockedAt,
    String? pinSalt,
    String? pinHash,
    int? pinFails,
    bool clearPin = false,
  }) {
    return UserProfile(
      uid: uid ?? this.uid,
      matricule: matricule ?? this.matricule,
      displayName: displayName ?? this.displayName,
      email: email ?? this.email,
      phone: phone ?? this.phone,
      campus: campus ?? this.campus,
      university: university ?? this.university,
      photoURL: photoURL ?? this.photoURL,
      role: role ?? this.role,
      balance: balance ?? this.balance,
      savedTickets: savedTickets ?? this.savedTickets,
      isBlocked: isBlocked ?? this.isBlocked,
      blockedReason: blockedReason ?? this.blockedReason,
      blockedAt: blockedAt ?? this.blockedAt,
      pinSalt: clearPin ? null : (pinSalt ?? this.pinSalt),
      pinHash: clearPin ? null : (pinHash ?? this.pinHash),
      pinFails: pinFails ?? this.pinFails,
    );
  }
}

class MealTicket {
  final String id;
  final String ticketNumber;
  final String dishId;
  final String dishName;
  final String canteenId;
  final String canteenName;
  final String mealType; // 'dejeuner' | 'diner'
  final int price;
  final String date;
  final String purchaseTime;
  final String status; // 'valid' | 'used' | 'cancelled'
  final String qrCodeData;
  final String? studentMatricule;
  final String? studentName;
  final String? usedTime;
  final String? usedAtIso;
  final String? transferredFrom;
  final String? transferredFromPhoto;
  final String? transferredTo;
  final String? transferredAt;
  final String? paymentMethod;

  const MealTicket({
    required this.id,
    required this.ticketNumber,
    this.dishId = '',
    required this.dishName,
    this.canteenId = 'resto-upgc-1',
    this.canteenName = 'Restaurant Universitaire 1 - Campus UPGC',
    required this.mealType,
    required this.price,
    required this.date,
    this.purchaseTime = '',
    required this.status,
    required this.qrCodeData,
    this.studentMatricule,
    this.studentName,
    this.usedTime,
    this.usedAtIso,
    this.transferredFrom,
    this.transferredFromPhoto,
    this.transferredTo,
    this.transferredAt,
    this.paymentMethod,
  });

  bool get isValid => status == 'valid';
  bool get isUsed => status == 'used';

  String get mealLabel =>
      (mealType == 'diner' || mealType == 'soir') ? 'Dîner (Soir)' : 'Déjeuner (Midi)';

  String get mealShortLabel =>
      (mealType == 'diner' || mealType == 'soir') ? 'Soir · 18h30–21h' : 'Midi · 11h30–14h30';

  factory MealTicket.fromJson(Map<String, dynamic> json) {
    final rawMeal = (json['mealType'] ?? 'dejeuner').toString().toLowerCase();
    return MealTicket(
      id: (json['id'] ?? json['ticketNumber'] ?? '').toString(),
      ticketNumber: (json['ticketNumber'] ?? json['id'] ?? '').toString(),
      dishId: (json['dishId'] ?? '').toString(),
      dishName: (json['dishName'] ?? 'Ticket Repas CROU').toString(),
      canteenId: (json['canteenId'] ?? 'resto-upgc-1').toString(),
      canteenName: (json['canteenName'] ?? 'Restaurant Universitaire 1 - Campus UPGC').toString(),
      mealType: (rawMeal == 'diner' || rawMeal == 'soir') ? 'diner' : 'dejeuner',
      price: (json['price'] as num?)?.toInt() ?? 200,
      date: (json['date'] ?? json['purchaseDate'] ?? '').toString(),
      purchaseTime: (json['purchaseTime'] ?? '').toString(),
      status: (json['status'] ?? 'valid').toString(),
      qrCodeData: (json['qrCodeData'] ?? json['ticketNumber'] ?? '').toString(),
      studentMatricule: json['studentMatricule']?.toString(),
      studentName: json['studentName']?.toString(),
      usedTime: (json['usedTime'] ?? json['usedAt'])?.toString(),
      usedAtIso: json['usedAtIso']?.toString(),
      transferredFrom: json['transferredFrom']?.toString(),
      transferredFromPhoto: json['transferredFromPhoto']?.toString(),
      transferredTo: json['transferredTo']?.toString(),
      transferredAt: json['transferredAt']?.toString(),
      paymentMethod: json['paymentMethod']?.toString(),
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'ticketNumber': ticketNumber,
      'dishId': dishId,
      'dishName': dishName,
      'canteenId': canteenId,
      'canteenName': canteenName,
      'mealType': mealType,
      'price': price,
      'date': date,
      'purchaseTime': purchaseTime,
      'status': status,
      'qrCodeData': qrCodeData,
      'studentMatricule': studentMatricule,
      'studentName': studentName,
      'usedTime': usedTime,
      'usedAtIso': usedAtIso,
      'transferredFrom': transferredFrom,
      'transferredFromPhoto': transferredFromPhoto,
      'transferredTo': transferredTo,
      'transferredAt': transferredAt,
      'paymentMethod': paymentMethod,
    };
  }
}

class Dish {
  final String id;
  final String name;
  final String description;
  final String category;
  final int price;
  final int regularPrice;
  final String mealType; // 'dejeuner' | 'diner'
  final bool isAvailable;
  final String imageUrl;
  final String canteenId;
  final List<String> tags;
  final double rating;
  final int ratingCount;
  final int? calories;

  const Dish({
    required this.id,
    required this.name,
    required this.description,
    required this.category,
    required this.price,
    required this.regularPrice,
    required this.mealType,
    this.isAvailable = true,
    required this.imageUrl,
    this.canteenId = 'all',
    this.tags = const ['Distribution Officielle', 'Resto U'],
    this.rating = 5.0,
    this.ratingCount = 1,
    this.calories,
  });

  String get categoryLabel {
    switch (category) {
      case 'entree':
        return 'Entrée';
      case 'dessert':
        return 'Dessert';
      case 'boisson':
        return 'Boisson';
      default:
        return 'Plat chaud';
    }
  }

  bool get hasAdminPhoto {
    final u = imageUrl.trim();
    return u.isNotEmpty && !u.contains('placeholder') && !u.contains('unsplash.com');
  }

  factory Dish.fromJson(Map<String, dynamic> json) {
    final rawMeal = (json['mealType'] ?? 'dejeuner').toString().toLowerCase();
    return Dish(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? 'Plat CROU').toString(),
      description: (json['description'] ?? '').toString(),
      category: (json['category'] ?? 'plat_principal').toString(),
      price: (json['price'] as num?)?.toInt() ?? 200,
      regularPrice: (json['regularPrice'] as num?)?.toInt() ?? 500,
      mealType: (rawMeal == 'diner' || rawMeal == 'soir') ? 'diner' : 'dejeuner',
      isAvailable: json['isAvailable'] != false,
      imageUrl: (json['imageUrl'] ?? '').toString(),
      canteenId: (json['canteenId'] ?? 'all').toString(),
      tags: (json['tags'] as List<dynamic>?)?.map((e) => e.toString()).toList() ??
          const ['Distribution Officielle', 'Resto U'],
      rating: (json['rating'] as num?)?.toDouble() ?? 5.0,
      ratingCount: (json['ratingCount'] as num?)?.toInt() ?? 1,
      calories: (json['calories'] as num?)?.toInt(),
    );
  }
}

class CartItem {
  final Dish dish;
  final int quantity;

  const CartItem({required this.dish, required this.quantity});

  CartItem copyWith({Dish? dish, int? quantity}) =>
      CartItem(dish: dish ?? this.dish, quantity: quantity ?? this.quantity);
}

class DishRatingSummary {
  final String dishKey;
  final int upCount;
  final int downCount;
  final int totalVotes;
  final int satisfactionPercent;

  const DishRatingSummary({
    required this.dishKey,
    required this.upCount,
    required this.downCount,
    required this.totalVotes,
    required this.satisfactionPercent,
  });

  factory DishRatingSummary.fromJson(Map<String, dynamic> json) {
    return DishRatingSummary(
      dishKey: (json['dishKey'] ?? '').toString(),
      upCount: (json['upCount'] as num?)?.toInt() ?? 0,
      downCount: (json['downCount'] as num?)?.toInt() ?? 0,
      totalVotes: (json['totalVotes'] as num?)?.toInt() ?? 0,
      satisfactionPercent: (json['satisfactionPercent'] as num?)?.toInt() ?? 100,
    );
  }
}

class Canteen {
  final String id;
  final String name;
  final String campus;
  final String city;
  final String status; // 'ouvert' | 'ferme' | 'bientot_ouvert'
  final String crowdLevel; // 'faible' | 'moyen' | 'eleve'
  final int waitingTimeMinutes;
  final String openingHoursDejeuner;
  final String openingHoursDiner;
  final String address;
  final double lat;
  final double lng;

  const Canteen({
    required this.id,
    required this.name,
    required this.campus,
    this.city = 'Korhogo',
    this.status = 'ouvert',
    required this.crowdLevel,
    required this.waitingTimeMinutes,
    this.openingHoursDejeuner = '11h30 - 14h30',
    this.openingHoursDiner = '18h30 - 21h00',
    this.address = 'Campus UPGC Korhogo',
    this.lat = 9.4174875,
    this.lng = -5.6225469,
  });

  factory Canteen.fromJson(Map<String, dynamic> json) {
    return Canteen(
      id: (json['id'] ?? 'resto-upgc-1').toString(),
      name: (json['name'] ?? 'Restaurant Universitaire CROU-K').toString(),
      campus: (json['campus'] ?? 'Campus UPGC Korhogo').toString(),
      city: (json['city'] ?? 'Korhogo').toString(),
      status: (json['status'] ?? 'ouvert').toString(),
      crowdLevel: (json['crowdLevel'] ?? 'faible').toString(),
      waitingTimeMinutes: (json['waitingTimeMinutes'] as num?)?.toInt() ?? 5,
      openingHoursDejeuner: (json['openingHoursDejeuner'] ?? '11h30 - 14h30').toString(),
      openingHoursDiner: (json['openingHoursDiner'] ?? '18h30 - 21h00').toString(),
      address: (json['address'] ?? json['location'] ?? 'Campus UPGC Korhogo').toString(),
      lat: (json['lat'] as num?)?.toDouble() ?? 9.4174875,
      lng: (json['lng'] as num?)?.toDouble() ?? -5.6225469,
    );
  }
}

class RadarMarker {
  final String anonId;
  final double lat;
  final double lng;
  final double? heading;
  final int distanceMeters;

  const RadarMarker({
    required this.anonId,
    required this.lat,
    required this.lng,
    this.heading,
    required this.distanceMeters,
  });

  factory RadarMarker.fromJson(Map<String, dynamic> json) {
    return RadarMarker(
      anonId: (json['anonId'] ?? '').toString(),
      lat: (json['lat'] as num?)?.toDouble() ?? 9.4174875,
      lng: (json['lng'] as num?)?.toDouble() ?? -5.6225469,
      heading: (json['heading'] as num?)?.toDouble(),
      distanceMeters: (json['distanceMeters'] as num?)?.toInt() ?? 0,
    );
  }
}

class QueueRadarSnapshot {
  final String canteenId;
  final String canteenName;
  final int activeCount;
  final String crowdLevel;
  final int estimatedWaitMinutes;
  final double scansPerMinute;
  final int recentScans10m;
  final List<RadarMarker> markers;

  const QueueRadarSnapshot({
    required this.canteenId,
    required this.canteenName,
    required this.activeCount,
    required this.crowdLevel,
    required this.estimatedWaitMinutes,
    required this.scansPerMinute,
    required this.recentScans10m,
    this.markers = const [],
  });

  factory QueueRadarSnapshot.fromJson(Map<String, dynamic> json) {
    final rawMarkers = json['markers'] as List<dynamic>? ?? const [];
    return QueueRadarSnapshot(
      canteenId: (json['canteenId'] ?? 'resto-upgc-1').toString(),
      canteenName: (json['canteenName'] ?? 'Resto U 1 - CROU-K').toString(),
      activeCount: (json['activeCount'] as num?)?.toInt() ?? 0,
      crowdLevel: (json['crowdLevel'] ?? 'faible').toString(),
      estimatedWaitMinutes: (json['estimatedWaitMinutes'] as num?)?.toInt() ?? 0,
      scansPerMinute: (json['scansPerMinute'] as num?)?.toDouble() ?? 0.0,
      recentScans10m: (json['recentScans10m'] as num?)?.toInt() ?? 0,
      markers: rawMarkers
          .whereType<Map>()
          .map((m) => RadarMarker.fromJson(Map<String, dynamic>.from(m)))
          .toList(),
    );
  }
}

enum WeatherConditionKind { clear, partlyCloudy, cloudy, fog, rain, storm }

class HourlyForecastPoint {
  final String timeIso;
  final String hourLabel;
  final double temperatureC;
  final int precipitationProb;
  final double precipitationMm;
  final int cloudCoverPct;
  final int windSpeedKmh;
  final bool isDay;
  final WeatherConditionKind condition;
  final String labelFr;

  const HourlyForecastPoint({
    required this.timeIso,
    required this.hourLabel,
    required this.temperatureC,
    required this.precipitationProb,
    required this.precipitationMm,
    required this.cloudCoverPct,
    required this.windSpeedKmh,
    required this.isDay,
    required this.condition,
    required this.labelFr,
  });

  factory HourlyForecastPoint.fromJson(Map<String, dynamic> json) {
    return HourlyForecastPoint(
      timeIso: (json['timeIso'] ?? '').toString(),
      hourLabel: (json['hourLabel'] ?? '').toString(),
      temperatureC: (json['temperatureC'] as num?)?.toDouble() ?? 28,
      precipitationProb: (json['precipitationProb'] as num?)?.toInt() ?? 0,
      precipitationMm: (json['precipitationMm'] as num?)?.toDouble() ?? 0,
      cloudCoverPct: (json['cloudCoverPct'] as num?)?.toInt() ?? 0,
      windSpeedKmh: (json['windSpeedKmh'] as num?)?.toInt() ?? 0,
      isDay: json['isDay'] != false,
      condition: WeatherConditionKind.values.firstWhere(
        (e) => e.name == (json['condition'] ?? 'clear').toString(),
        orElse: () => WeatherConditionKind.clear,
      ),
      labelFr: (json['labelFr'] ?? 'Ciel dégagé').toString(),
    );
  }

  Map<String, dynamic> toJson() => {
        'timeIso': timeIso,
        'hourLabel': hourLabel,
        'temperatureC': temperatureC,
        'precipitationProb': precipitationProb,
        'precipitationMm': precipitationMm,
        'cloudCoverPct': cloudCoverPct,
        'windSpeedKmh': windSpeedKmh,
        'isDay': isDay,
        'condition': condition.name,
        'labelFr': labelFr,
      };
}

class DailyForecastPoint {
  final String dateIso;
  final String dayLabel;
  final int tempMaxC;
  final int tempMinC;
  final int precipitationProbMax;
  final WeatherConditionKind condition;
  final String labelFr;

  const DailyForecastPoint({
    required this.dateIso,
    required this.dayLabel,
    required this.tempMaxC,
    required this.tempMinC,
    required this.precipitationProbMax,
    required this.condition,
    required this.labelFr,
  });

  factory DailyForecastPoint.fromJson(Map<String, dynamic> json) {
    return DailyForecastPoint(
      dateIso: (json['dateIso'] ?? '').toString(),
      dayLabel: (json['dayLabel'] ?? '').toString(),
      tempMaxC: (json['tempMaxC'] as num?)?.toInt() ?? 33,
      tempMinC: (json['tempMinC'] as num?)?.toInt() ?? 22,
      precipitationProbMax: (json['precipitationProbMax'] as num?)?.toInt() ?? 0,
      condition: WeatherConditionKind.values.firstWhere(
        (e) => e.name == (json['condition'] ?? 'clear').toString(),
        orElse: () => WeatherConditionKind.clear,
      ),
      labelFr: (json['labelFr'] ?? 'Ciel dégagé').toString(),
    );
  }

  Map<String, dynamic> toJson() => {
        'dateIso': dateIso,
        'dayLabel': dayLabel,
        'tempMaxC': tempMaxC,
        'tempMinC': tempMinC,
        'precipitationProbMax': precipitationProbMax,
        'condition': condition.name,
        'labelFr': labelFr,
      };
}

class LiveWeatherData {
  final double temperatureC;
  final int apparentTemperatureC;
  final int humidityPct;
  final int windSpeedKmh;
  final int cloudCoverPct;
  final double precipitationMm;
  final bool isDay;
  final int weatherCode;
  final WeatherConditionKind condition;
  final String labelFr;
  final String city;
  final List<HourlyForecastPoint> hourly;
  final List<DailyForecastPoint> daily;
  final int fetchedAtMs;

  const LiveWeatherData({
    required this.temperatureC,
    required this.apparentTemperatureC,
    required this.humidityPct,
    required this.windSpeedKmh,
    required this.cloudCoverPct,
    required this.precipitationMm,
    required this.isDay,
    required this.weatherCode,
    required this.condition,
    required this.labelFr,
    required this.city,
    this.hourly = const [],
    this.daily = const [],
    required this.fetchedAtMs,
  });

  factory LiveWeatherData.fromJson(Map<String, dynamic> json) {
    return LiveWeatherData(
      temperatureC: (json['temperatureC'] as num?)?.toDouble() ?? 30,
      apparentTemperatureC: (json['apparentTemperatureC'] as num?)?.toInt() ?? 31,
      humidityPct: (json['humidityPct'] as num?)?.toInt() ?? 50,
      windSpeedKmh: (json['windSpeedKmh'] as num?)?.toInt() ?? 8,
      cloudCoverPct: (json['cloudCoverPct'] as num?)?.toInt() ?? 15,
      precipitationMm: (json['precipitationMm'] as num?)?.toDouble() ?? 0,
      isDay: json['isDay'] != false,
      weatherCode: (json['weatherCode'] as num?)?.toInt() ?? 0,
      condition: WeatherConditionKind.values.firstWhere(
        (e) => e.name == (json['condition'] ?? 'clear').toString(),
        orElse: () => WeatherConditionKind.clear,
      ),
      labelFr: (json['labelFr'] ?? 'Ciel dégagé').toString(),
      city: (json['city'] ?? 'Korhogo').toString(),
      hourly: (json['hourly'] as List<dynamic>? ?? const [])
          .whereType<Map>()
          .map((e) => HourlyForecastPoint.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
      daily: (json['daily'] as List<dynamic>? ?? const [])
          .whereType<Map>()
          .map((e) => DailyForecastPoint.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
      fetchedAtMs: (json['fetchedAtMs'] as num?)?.toInt() ?? DateTime.now().millisecondsSinceEpoch,
    );
  }

  Map<String, dynamic> toJson() => {
        'temperatureC': temperatureC,
        'apparentTemperatureC': apparentTemperatureC,
        'humidityPct': humidityPct,
        'windSpeedKmh': windSpeedKmh,
        'cloudCoverPct': cloudCoverPct,
        'precipitationMm': precipitationMm,
        'isDay': isDay,
        'weatherCode': weatherCode,
        'condition': condition.name,
        'labelFr': labelFr,
        'city': city,
        'hourly': hourly.map((e) => e.toJson()).toList(),
        'daily': daily.map((e) => e.toJson()).toList(),
        'fetchedAtMs': fetchedAtMs,
      };
}

class MysteryRevealedCard {
  final int slotIndex;
  final String dishName;
  final int votes;
  final int percent;

  const MysteryRevealedCard({
    required this.slotIndex,
    required this.dishName,
    required this.votes,
    required this.percent,
  });

  factory MysteryRevealedCard.fromJson(Map<String, dynamic> json) {
    return MysteryRevealedCard(
      slotIndex: (json['slotIndex'] as num?)?.toInt() ?? 0,
      dishName: (json['dishName'] ?? 'Plat mystère').toString(),
      votes: (json['votes'] as num?)?.toInt() ?? 0,
      percent: (json['percent'] as num?)?.toInt() ?? 0,
    );
  }
}

class MysterySeason {
  final String id;
  final String seasonLabel;
  final String mealType;
  final String status; // 'voting' | 'revealed' | 'archived'
  final String? winningDishName;
  final List<MysteryRevealedCard> revealedCards;

  const MysterySeason({
    required this.id,
    required this.seasonLabel,
    required this.mealType,
    required this.status,
    this.winningDishName,
    this.revealedCards = const [],
  });

  factory MysterySeason.fromJson(Map<String, dynamic> json) {
    final cards = json['revealedCards'] as List<dynamic>? ?? const [];
    return MysterySeason(
      id: (json['id'] ?? '').toString(),
      seasonLabel: (json['seasonLabel'] ?? 'Saison CROU-K').toString(),
      mealType: (json['mealType'] ?? 'dejeuner').toString(),
      status: (json['status'] ?? 'voting').toString(),
      winningDishName: json['winningDishName']?.toString(),
      revealedCards: cards
          .whereType<Map>()
          .map((c) => MysteryRevealedCard.fromJson(Map<String, dynamic>.from(c)))
          .toList(),
    );
  }
}

class StudentReceipt {
  final String id;
  final String reference;
  final String paymentId;
  final int amountFcfa;
  final int baseAmountFcfa;
  final int feesAmountFcfa;
  final int ticketCount;
  final String paymentMethod;
  final String canteenName;
  final String displayDate;
  final String displayTime;
  final List<String> ticketNumbers;

  const StudentReceipt({
    required this.id,
    required this.reference,
    required this.paymentId,
    required this.amountFcfa,
    required this.baseAmountFcfa,
    required this.feesAmountFcfa,
    required this.ticketCount,
    required this.paymentMethod,
    required this.canteenName,
    required this.displayDate,
    required this.displayTime,
    required this.ticketNumbers,
  });

  factory StudentReceipt.fromJson(Map<String, dynamic> json) {
    return StudentReceipt(
      id: (json['id'] ?? '').toString(),
      reference: (json['reference'] ?? '').toString(),
      paymentId: (json['paymentId'] ?? '').toString(),
      amountFcfa: (json['amountFcfa'] as num?)?.toInt() ?? 0,
      baseAmountFcfa: (json['baseAmountFcfa'] as num?)?.toInt() ?? 0,
      feesAmountFcfa: (json['feesAmountFcfa'] as num?)?.toInt() ?? 0,
      ticketCount: (json['ticketCount'] as num?)?.toInt() ?? 1,
      paymentMethod: (json['paymentMethod'] ?? 'Wave').toString(),
      canteenName: (json['canteenName'] ?? 'Resto U 1 UPGC').toString(),
      displayDate: (json['displayDate'] ?? '').toString(),
      displayTime: (json['displayTime'] ?? '').toString(),
      ticketNumbers: (json['ticketNumbers'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const [],
    );
  }
}

class ReceiptsSummary {
  final String monthLabel;
  final int totalSpentFcfa;
  final int ticketsBoughtCount;
  final int mealsTakenCount;
  final int subsidiesSavedFcfa;
  final int ordersCount;

  const ReceiptsSummary({
    required this.monthLabel,
    required this.totalSpentFcfa,
    required this.ticketsBoughtCount,
    required this.mealsTakenCount,
    required this.subsidiesSavedFcfa,
    required this.ordersCount,
  });

  factory ReceiptsSummary.fromJson(Map<String, dynamic> json) {
    return ReceiptsSummary(
      monthLabel: (json['monthLabel'] ?? 'Ce mois').toString(),
      totalSpentFcfa: (json['totalSpentFcfa'] as num?)?.toInt() ?? 0,
      ticketsBoughtCount: (json['ticketsBoughtCount'] as num?)?.toInt() ?? 0,
      mealsTakenCount: (json['mealsTakenCount'] as num?)?.toInt() ?? 0,
      subsidiesSavedFcfa: (json['subsidiesSavedFcfa'] as num?)?.toInt() ?? 0,
      ordersCount: (json['ordersCount'] as num?)?.toInt() ?? 0,
    );
  }
}

class DailyLedger {
  final String date;
  final String formattedDate;
  final int totalTicketsSold;
  final int mealsValidated;
  final int ticketsInCirculation;
  final int revenueCollected;

  const DailyLedger({
    required this.date,
    required this.formattedDate,
    required this.totalTicketsSold,
    required this.mealsValidated,
    required this.ticketsInCirculation,
    required this.revenueCollected,
  });

  factory DailyLedger.fromJson(Map<String, dynamic> json) {
    return DailyLedger(
      date: (json['date'] ?? '').toString(),
      formattedDate: (json['formattedDate'] ?? '').toString(),
      totalTicketsSold: (json['totalTicketsSold'] as num?)?.toInt() ?? 0,
      mealsValidated: (json['mealsValidated'] as num?)?.toInt() ?? 0,
      ticketsInCirculation: (json['ticketsInCirculation'] as num?)?.toInt() ?? 0,
      revenueCollected: (json['revenueCollected'] as num?)?.toInt() ?? 0,
    );
  }
}

class FraudLog {
  final String id;
  final String matricule;
  final String studentName;
  final String ticketNumber;
  final String reason;
  final String timestamp;
  final String severity;

  const FraudLog({
    required this.id,
    required this.matricule,
    required this.studentName,
    required this.ticketNumber,
    required this.reason,
    required this.timestamp,
    required this.severity,
  });

  factory FraudLog.fromJson(Map<String, dynamic> json) {
    return FraudLog(
      id: (json['id'] ?? '').toString(),
      matricule: (json['matricule'] ?? 'INCONNU').toString(),
      studentName: (json['studentName'] ?? 'Étudiant').toString(),
      ticketNumber: (json['ticketNumber'] ?? '').toString(),
      reason: (json['reason'] ?? '').toString(),
      timestamp: (json['timestamp'] ?? '').toString(),
      severity: (json['severity'] ?? 'medium').toString(),
    );
  }
}

class AdminStudentSummary {
  final String docId;
  final String matricule;
  final String displayName;
  final String? email;
  final String? phone;
  final String campus;
  final bool isBlocked;
  final String? blockedReason;
  final bool hasPin;
  final int validTicketsCount;
  final int usedTicketsCount;

  const AdminStudentSummary({
    required this.docId,
    required this.matricule,
    required this.displayName,
    this.email,
    this.phone,
    this.campus = 'Campus UPGC Korhogo',
    this.isBlocked = false,
    this.blockedReason,
    this.hasPin = false,
    this.validTicketsCount = 0,
    this.usedTicketsCount = 0,
  });

  factory AdminStudentSummary.fromJson(Map<String, dynamic> json) {
    return AdminStudentSummary(
      docId: (json['docId'] ?? json['matricule'] ?? '').toString(),
      matricule: (json['matricule'] ?? '').toString(),
      displayName: (json['displayName'] ?? 'Étudiant UPGC').toString(),
      email: json['email']?.toString(),
      phone: json['phone']?.toString(),
      campus: (json['campus'] ?? 'Campus UPGC Korhogo').toString(),
      isBlocked: json['isBlocked'] == true,
      blockedReason: json['blockedReason']?.toString(),
      hasPin: json['hasPin'] == true ||
          (json['pinHash'] != null && json['pinHash'].toString().isNotEmpty),
      validTicketsCount: (json['validTicketsCount'] as num?)?.toInt() ?? 0,
      usedTicketsCount: (json['usedTicketsCount'] as num?)?.toInt() ?? 0,
    );
  }
}


class TurnstileP2pSessionInfo {
  final String sessionCode;
  final String canteenId;
  final String canteenName;
  final int validCount;
  final int targetCount;
  final bool strictGeo;

  const TurnstileP2pSessionInfo({
    required this.sessionCode,
    required this.canteenId,
    required this.canteenName,
    required this.validCount,
    required this.targetCount,
    required this.strictGeo,
  });

  factory TurnstileP2pSessionInfo.fromJson(Map<String, dynamic> json) {
    return TurnstileP2pSessionInfo(
      sessionCode: (json['sessionCode'] ?? '').toString().trim().toUpperCase(),
      canteenId: (json['canteenId'] ?? 'resto-upgc-1').toString(),
      canteenName: (json['canteenName'] ?? 'Resto U UPGC Korhogo').toString(),
      validCount: (json['validCount'] as num?)?.toInt() ?? 0,
      targetCount: (json['targetCount'] as num?)?.toInt() ?? 10,
      strictGeo: json['strictGeo'] != false,
    );
  }
}

class AppNotificationItem {
  final String id;
  final String title;
  final String body;
  final String url;
  final String timestampLabel;
  final int timestampMs;
  final bool read;
  final String source;

  const AppNotificationItem({
    required this.id,
    required this.title,
    required this.body,
    this.url = '/',
    required this.timestampLabel,
    required this.timestampMs,
    this.read = false,
    this.source = 'server',
  });

  AppNotificationItem copyWith({
    bool? read,
  }) {
    return AppNotificationItem(
      id: id,
      title: title,
      body: body,
      url: url,
      timestampLabel: timestampLabel,
      timestampMs: timestampMs,
      read: read ?? this.read,
      source: source,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        'body': body,
        'url': url,
        'timestampLabel': timestampLabel,
        'timestampMs': timestampMs,
        'read': read,
        'source': source,
      };

  static String formatTimestampLabel(int tsMs) {
    if (tsMs <= 0) return 'À l’instant';
    final dt = DateTime.fromMillisecondsSinceEpoch(tsMs).toLocal();
    final now = DateTime.now();
    final hh = dt.hour.toString().padLeft(2, '0');
    final mm = dt.minute.toString().padLeft(2, '0');
    final sameDay = dt.year == now.year && dt.month == now.month && dt.day == now.day;
    if (sameDay) return '$hh:$mm';
    final dd = dt.day.toString().padLeft(2, '0');
    final mo = dt.month.toString().padLeft(2, '0');
    return '$dd/$mo $hh:$mm';
  }

  factory AppNotificationItem.fromJson(Map<String, dynamic> json) {
    final tsMs = (json['timestampMs'] as num?)?.toInt() ??
        DateTime.tryParse((json['createdAt'] ?? '').toString())
            ?.millisecondsSinceEpoch ??
        DateTime.now().millisecondsSinceEpoch;
    final label = (json['timestampLabel'] ?? '').toString().trim();
    return AppNotificationItem(
      id: (json['id'] ?? json['notifId'] ?? json['campaignId'] ?? 'n_$tsMs').toString(),
      title: (json['title'] ?? 'Programas CROU-K').toString(),
      body: (json['body'] ?? json['message'] ?? '').toString(),
      url: (json['url'] ?? '/').toString(),
      timestampLabel: label.isNotEmpty ? label : formatTimestampLabel(tsMs),
      timestampMs: tsMs,
      read: json['read'] == true,
      source: (json['source'] ?? 'server').toString(),
    );
  }
}

class BadingTemplate {
  final String id;
  final String label;
  final String title;
  final String body;
  final String url;

  const BadingTemplate({
    required this.id,
    required this.label,
    required this.title,
    required this.body,
    required this.url,
  });

  factory BadingTemplate.fromJson(Map<String, dynamic> json) {
    return BadingTemplate(
      id: (json['id'] ?? '').toString(),
      label: (json['label'] ?? 'Modèle').toString(),
      title: (json['title'] ?? '').toString(),
      body: (json['body'] ?? '').toString(),
      url: (json['url'] ?? '/').toString(),
    );
  }

  static const List<BadingTemplate> defaults = [
    BadingTemplate(
      id: 'bading-midi-boss',
      label: 'Coup de chaud Midi',
      title: 'Yako le rang, viens prendre ton ticket ! 🔥',
      body:
          'La marmite du CROU chauffe déjà ! Commande ton ticket à 200 F sur Programas en 2 clics et passe au tourniquet comme un boss 😎🍛',
      url: '/',
    ),
    BadingTemplate(
      id: 'bading-ventre',
      label: 'Rappel gourmand',
      title: "Ton ventre t'appelle déjà non ? 😋",
      body:
          'Ne viens pas négocier devant le guichet hein ! Prends ton ticket sur Programas maintenant et sors ton QR code tranquille 🚀',
      url: '/',
    ),
    BadingTemplate(
      id: 'bading-zero-monnaie',
      label: 'Zéro galère monnaie',
      title: 'Laisse la monnaie derrière nous ! 💳',
      body:
          '200 F net, zéro souci de jeton ! Wave ou Mobile Money sur Programas et tu manges calé au Resto U 🍽️✨',
      url: '/',
    ),
    BadingTemplate(
      id: 'bading-radar-calme',
      label: 'Radar + Ticket',
      title: 'Check le Radar et gère ton ticket ! 📍',
      body:
          'Regarde la file d’attente au Resto U sur Programas, commande ton ticket depuis la classe et fonce manger sans stress 🏃‍♂️💨',
      url: '/#radar',
    ),
  ];
}

class PushAdminStats {
  final int activeDevices;
  final int iosCount;
  final int androidCount;
  final int fcmAndroidCount;
  final int desktopCount;
  final bool autoDailyEnabled;
  final String? warning;
  final List<BadingTemplate> templates;

  const PushAdminStats({
    required this.activeDevices,
    required this.iosCount,
    required this.androidCount,
    required this.fcmAndroidCount,
    required this.desktopCount,
    required this.autoDailyEnabled,
    this.warning,
    required this.templates,
  });

  factory PushAdminStats.fromJson(Map<String, dynamic> json) {
    final rawTemplates = json['templates'];
    final templates = (rawTemplates is List && rawTemplates.isNotEmpty)
        ? rawTemplates
            .whereType<Map>()
            .map((e) => BadingTemplate.fromJson(Map<String, dynamic>.from(e)))
            .toList()
        : BadingTemplate.defaults;
    return PushAdminStats(
      activeDevices: (json['activeDevices'] as num?)?.toInt() ?? 0,
      iosCount: (json['iosCount'] as num?)?.toInt() ?? 0,
      androidCount: (json['androidCount'] as num?)?.toInt() ?? 0,
      fcmAndroidCount: (json['fcmAndroidCount'] as num?)?.toInt() ?? 0,
      desktopCount: (json['desktopCount'] as num?)?.toInt() ?? 0,
      autoDailyEnabled: json['autoDailyEnabled'] != false,
      warning: json['warning']?.toString(),
      templates: templates,
    );
  }
}

class PushBroadcastResult {
  final int totalDevices;
  final int sentCount;
  final int failedCount;
  final int cleanedCount;
  final int fcmSentCount;

  const PushBroadcastResult({
    required this.totalDevices,
    required this.sentCount,
    required this.failedCount,
    required this.cleanedCount,
    required this.fcmSentCount,
  });

  factory PushBroadcastResult.fromJson(Map<String, dynamic> json) {
    return PushBroadcastResult(
      totalDevices: (json['totalDevices'] as num?)?.toInt() ?? 0,
      sentCount: (json['sentCount'] as num?)?.toInt() ?? 0,
      failedCount: (json['failedCount'] as num?)?.toInt() ?? 0,
      cleanedCount: (json['cleanedCount'] as num?)?.toInt() ?? 0,
      fcmSentCount: (json['fcmSentCount'] as num?)?.toInt() ?? 0,
    );
  }
}

