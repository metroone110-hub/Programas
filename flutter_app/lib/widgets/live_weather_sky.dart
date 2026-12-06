import 'dart:math' as math;
import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../models/models.dart';
import '../theme/app_theme.dart';

/// Animated Live Weather Sky hero banner matching `LiveWeatherSky.tsx`
class LiveWeatherSky extends StatefulWidget {
  final Canteen canteen;
  final LiveWeatherData? weather;
  final bool isRefreshing;
  final VoidCallback? onRefresh;

  const LiveWeatherSky({
    super.key,
    required this.canteen,
    required this.weather,
    this.isRefreshing = false,
    this.onRefresh,
  });

  @override
  State<LiveWeatherSky> createState() => _LiveWeatherSkyState();
}

class _LiveWeatherSkyState extends State<LiveWeatherSky>
    with SingleTickerProviderStateMixin {
  late final AnimationController _anim;
  bool _forecastExpanded = false;
  int? _previewHourIdx;

  @override
  void initState() {
    super.initState();
    _anim = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 60),
    )..repeat();
  }

  @override
  void dispose() {
    _anim.dispose();
    super.dispose();
  }

  HourlyForecastPoint? get _previewHour {
    final list = widget.weather?.hourly ?? const [];
    if (_previewHourIdx == null || _previewHourIdx! < 0 || _previewHourIdx! >= list.length) {
      return null;
    }
    return list[_previewHourIdx!];
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final weather = widget.weather;
    final preview = _previewHour;

    final effectiveCondition =
        preview?.condition ?? weather?.condition ?? WeatherConditionKind.partlyCloudy;
    final effectiveIsDay =
        preview?.isDay ?? weather?.isDay ?? (DateTime.now().hour >= 6 && DateTime.now().hour < 18);
    final effectiveCloudCover = preview?.cloudCoverPct ?? weather?.cloudCoverPct ?? 25;
    final effectiveWindKmh = preview?.windSpeedKmh ?? weather?.windSpeedKmh ?? 8;
    final effectivePrecip = preview?.precipitationMm ?? weather?.precipitationMm ?? 0.0;

    final activeTemp = preview != null
        ? '${preview.temperatureC.round()}°'
        : weather != null
            ? '${weather.temperatureC.round()}°'
            : '--°';

    final activeLabel = preview != null
        ? '${preview.labelFr} · Prévu à ${preview.hourLabel}'
        : weather != null
            ? '${weather.labelFr} · ${weather.city}'
            : '${widget.canteen.city} · Météo campus';

    final hourlyList = weather?.hourly ?? const [];
    final dailyList = weather?.daily ?? const [];
    final hasForecast = hourlyList.isNotEmpty || dailyList.isNotEmpty;

    final quickHorizon = <HourlyForecastPoint>[
      if (hourlyList.length > 3) hourlyList[3],
      if (hourlyList.length > 6) hourlyList[6],
      if (hourlyList.length > 9) hourlyList[9],
    ];

    final weekMin = dailyList.isNotEmpty
        ? dailyList.map((d) => d.tempMinC).reduce(math.min)
        : 20;
    final weekMax = dailyList.isNotEmpty
        ? dailyList.map((d) => d.tempMaxC).reduce(math.max)
        : 36;
    final weekSpan = math.max(1, weekMax - weekMin);

    return ClipRect(
      child: Stack(
        children: [
          // Animated Sky Canvas
          Positioned.fill(
            child: AnimatedBuilder(
              animation: _anim,
              builder: (context, _) {
                return CustomPaint(
                  painter: _SkyPainter(
                    timeSec: _anim.value * 60.0,
                    condition: effectiveCondition,
                    isDay: effectiveIsDay,
                    cloudCoverPct: effectiveCloudCover,
                    windSpeedKmh: effectiveWindKmh,
                    precipMm: effectivePrecip,
                  ),
                );
              },
            ),
          ),

          // Subtle readability vignette
          Positioned.fill(
            child: IgnorePointer(
              child: Container(
                decoration: const BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Color(0x470A1222),
                      Color(0x1A0A1222),
                      Colors.transparent,
                    ],
                    stops: [0.0, 0.64, 1.0],
                  ),
                ),
              ),
            ),
          ),

          // Bottom blend fade into page background
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            height: 54,
            child: IgnorePointer(
              child: Container(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [c.bg.withValues(alpha: 0.0), c.bg],
                  ),
                ),
              ),
            ),
          ),

          // Foreground content
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 18, 16, 36),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Text(
                              'Accueil',
                              style: TextStyle(
                                fontSize: 32,
                                fontWeight: FontWeight.w800,
                                letterSpacing: -0.9,
                                height: 1.06,
                                color: Colors.white,
                                shadows: [
                                  Shadow(
                                    color: Color(0x48000000),
                                    blurRadius: 10,
                                    offset: Offset(0, 1),
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              widget.canteen.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w600,
                                color: Color(0xE6FFFFFF),
                                shadows: [
                                  Shadow(
                                    color: Color(0x48000000),
                                    blurRadius: 4,
                                    offset: Offset(0, 1),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              activeTemp,
                              style: const TextStyle(
                                fontSize: 34,
                                height: 1.0,
                                fontWeight: FontWeight.w800,
                                letterSpacing: -0.8,
                                color: Colors.white,
                                shadows: [
                                  Shadow(
                                    color: Color(0x48000000),
                                    blurRadius: 10,
                                    offset: Offset(0, 2),
                                  ),
                                ],
                              ),
                            ),
                            if (widget.onRefresh != null)
                              GestureDetector(
                                onTap: () {
                                  HapticFeedback.lightImpact();
                                  setState(() => _previewHourIdx = null);
                                  widget.onRefresh?.call();
                                },
                                child: Padding(
                                  padding: const EdgeInsets.only(left: 6),
                                  child: Icon(
                                    Icons.refresh_rounded,
                                    size: 18,
                                    color: widget.isRefreshing
                                        ? Colors.white.withValues(alpha: 0.45)
                                        : Colors.white.withValues(alpha: 0.85),
                                  ),
                                ),
                              ),
                          ],
                        ),
                        const SizedBox(height: 3),
                        Text(
                          activeLabel,
                          style: const TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: Color(0xF2FFFFFF),
                            shadows: [
                              Shadow(color: Color(0x4D000000), blurRadius: 4, offset: Offset(0, 1)),
                            ],
                          ),
                        ),
                        if (weather != null) ...[
                          const SizedBox(height: 2),
                          Text(
                            'Nuages $effectiveCloudCover% · Vent $effectiveWindKmh km/h'
                            '${effectivePrecip > 0 ? ' · Pluie ${effectivePrecip.toStringAsFixed(1)} mm' : ''}'
                            '${preview != null && preview.precipitationProb > 0 ? ' · Risque ${preview.precipitationProb}%' : ''}',
                            style: const TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w500,
                              color: Color(0xD9FFFFFF),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ],
                ),

                if (hasForecast) ...[
                  const SizedBox(height: 12),
                  // Prévisions toggle glass bar
                  ClipRRect(
                    borderRadius: BorderRadius.circular(16),
                    child: BackdropFilter(
                      filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10),
                      child: Material(
                        color: const Color(0x33000000),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(16),
                          side: const BorderSide(color: Color(0x26FFFFFF)),
                        ),
                        child: InkWell(
                          onTap: () {
                            HapticFeedback.lightImpact();
                            setState(() => _forecastExpanded = !_forecastExpanded);
                          },
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Row(
                                    children: [
                                      const Text(
                                        'PRÉVISIONS',
                                        style: TextStyle(
                                          fontSize: 11.5,
                                          fontWeight: FontWeight.w800,
                                          letterSpacing: 0.7,
                                          color: Color(0xE6FFFFFF),
                                        ),
                                      ),
                                      const SizedBox(width: 10),
                                      if (!_forecastExpanded && quickHorizon.isNotEmpty)
                                        Expanded(
                                          child: Row(
                                            children: quickHorizon.map((pt) {
                                              return Padding(
                                                padding: const EdgeInsets.only(right: 10),
                                                child: Row(
                                                  mainAxisSize: MainAxisSize.min,
                                                  children: [
                                                    Text(
                                                      pt.hourLabel,
                                                      style: const TextStyle(
                                                        fontSize: 12,
                                                        fontWeight: FontWeight.w600,
                                                        color: Color(0xB3FFFFFF),
                                                      ),
                                                    ),
                                                    const SizedBox(width: 3),
                                                    _ConditionIcon(
                                                      condition: pt.condition,
                                                      isDay: pt.isDay,
                                                      size: 13.5,
                                                    ),
                                                    const SizedBox(width: 3),
                                                    Text(
                                                      '${pt.temperatureC.round()}°',
                                                      style: const TextStyle(
                                                        fontSize: 12.5,
                                                        fontWeight: FontWeight.w700,
                                                        color: Colors.white,
                                                      ),
                                                    ),
                                                    if (pt.precipitationProb >= 20) ...[
                                                      const SizedBox(width: 2),
                                                      Text(
                                                        '${pt.precipitationProb}%',
                                                        style: const TextStyle(
                                                          fontSize: 11,
                                                          fontWeight: FontWeight.w700,
                                                          color: Color(0xFFBAE6FD),
                                                        ),
                                                      ),
                                                    ],
                                                  ],
                                                ),
                                              );
                                            }).toList(),
                                          ),
                                        )
                                      else if (_forecastExpanded)
                                        const Expanded(
                                          child: Text(
                                            'Touche une heure pour simuler le ciel',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(
                                              fontSize: 12,
                                              color: Color(0xBFFFFFFF),
                                            ),
                                          ),
                                        ),
                                    ],
                                  ),
                                ),
                                AnimatedRotation(
                                  turns: _forecastExpanded ? 0.5 : 0.0,
                                  duration: const Duration(milliseconds: 220),
                                  child: const Icon(
                                    Icons.keyboard_arrow_down_rounded,
                                    color: Color(0xD9FFFFFF),
                                    size: 19,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),

                  // Expanded Hourly + 3-Day Glass Panel
                  AnimatedCrossFade(
                    duration: const Duration(milliseconds: 240),
                    crossFadeState: _forecastExpanded
                        ? CrossFadeState.showFirst
                        : CrossFadeState.showSecond,
                    secondChild: const SizedBox.shrink(),
                    firstChild: Padding(
                      padding: const EdgeInsets.only(top: 10),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(20),
                        child: BackdropFilter(
                          filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
                          child: Container(
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              color: const Color(0x47000000),
                              borderRadius: BorderRadius.circular(20),
                              border: Border.all(color: const Color(0x26FFFFFF)),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                if (preview != null) ...[
                                  Row(
                                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                    children: [
                                      Expanded(
                                        child: Text(
                                          'Aperçu du ciel à ${preview.hourLabel} (${preview.labelFr})',
                                          style: const TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w500,
                                            color: Color(0xD9FFFFFF),
                                          ),
                                        ),
                                      ),
                                      GestureDetector(
                                        onTap: () => setState(() => _previewHourIdx = null),
                                        child: const Text(
                                          'Maintenant',
                                          style: TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w800,
                                            color: Color(0xFFFDE68A),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                  const Divider(color: Color(0x1AFFFFFF), height: 14),
                                ],

                                if (hourlyList.isNotEmpty)
                                  SizedBox(
                                    height: 82,
                                    child: ListView.separated(
                                      scrollDirection: Axis.horizontal,
                                      itemCount: hourlyList.length,
                                      separatorBuilder: (_, __) => const SizedBox(width: 6),
                                      itemBuilder: (_, idx) {
                                        final pt = hourlyList[idx];
                                        final selected = _previewHourIdx == idx ||
                                            (_previewHourIdx == null && idx == 0);
                                        return GestureDetector(
                                          onTap: () {
                                            HapticFeedback.selectionClick();
                                            setState(() => _previewHourIdx = idx == 0 ? null : idx);
                                          },
                                          child: Container(
                                            width: 56,
                                            padding: const EdgeInsets.symmetric(
                                              vertical: 7,
                                              horizontal: 6,
                                            ),
                                            decoration: BoxDecoration(
                                              color: selected
                                                  ? const Color(0x40FFFFFF)
                                                  : Colors.transparent,
                                              borderRadius: BorderRadius.circular(14),
                                              border: Border.all(
                                                color: selected
                                                    ? const Color(0x59FFFFFF)
                                                    : Colors.transparent,
                                              ),
                                            ),
                                            child: Column(
                                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                              children: [
                                                Text(
                                                  pt.hourLabel,
                                                  style: const TextStyle(
                                                    fontSize: 11.5,
                                                    fontWeight: FontWeight.w600,
                                                    color: Color(0xD9FFFFFF),
                                                  ),
                                                ),
                                                _ConditionIcon(
                                                  condition: pt.condition,
                                                  isDay: pt.isDay,
                                                  size: 16,
                                                ),
                                                pt.precipitationProb >= 15
                                                    ? Text(
                                                        '💧${pt.precipitationProb}%',
                                                        style: const TextStyle(
                                                          fontSize: 10,
                                                          fontWeight: FontWeight.w700,
                                                          color: Color(0xFFBAE6FD),
                                                        ),
                                                      )
                                                    : const Text(
                                                        '—',
                                                        style: TextStyle(
                                                          fontSize: 10,
                                                          color: Color(0x66FFFFFF),
                                                        ),
                                                      ),
                                                Text(
                                                  '${pt.temperatureC.round()}°',
                                                  style: const TextStyle(
                                                    fontSize: 13,
                                                    fontWeight: FontWeight.w700,
                                                    color: Colors.white,
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                        );
                                      },
                                    ),
                                  ),

                                if (dailyList.isNotEmpty) ...[
                                  const Divider(color: Color(0x1EFFFFFF), height: 18),
                                  for (final day in dailyList)
                                    Padding(
                                      padding: const EdgeInsets.symmetric(vertical: 4),
                                      child: Row(
                                        children: [
                                          SizedBox(
                                            width: 92,
                                            child: Text(
                                              day.dayLabel,
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: const TextStyle(
                                                fontSize: 13,
                                                fontWeight: FontWeight.w600,
                                                color: Colors.white,
                                              ),
                                            ),
                                          ),
                                          SizedBox(
                                            width: 64,
                                            child: Row(
                                              children: [
                                                _ConditionIcon(
                                                  condition: day.condition,
                                                  isDay: true,
                                                  size: 16,
                                                ),
                                                if (day.precipitationProbMax >= 15) ...[
                                                  const SizedBox(width: 4),
                                                  Text(
                                                    '${day.precipitationProbMax}%',
                                                    style: const TextStyle(
                                                      fontSize: 11,
                                                      fontWeight: FontWeight.w700,
                                                      color: Color(0xFFBAE6FD),
                                                    ),
                                                  ),
                                                ],
                                              ],
                                            ),
                                          ),
                                          SizedBox(
                                            width: 30,
                                            child: Text(
                                              '${day.tempMinC}°',
                                              textAlign: TextAlign.right,
                                              style: const TextStyle(
                                                fontSize: 13,
                                                fontWeight: FontWeight.w600,
                                                color: Color(0xB3FFFFFF),
                                              ),
                                            ),
                                          ),
                                          const SizedBox(width: 8),
                                          Expanded(
                                            child: LayoutBuilder(
                                              builder: (_, constraints) {
                                                final w = constraints.maxWidth;
                                                final leftPct = ((day.tempMinC - weekMin) / weekSpan)
                                                    .clamp(0.0, 1.0);
                                                final widthPct =
                                                    (((day.tempMaxC - day.tempMinC) / weekSpan)
                                                            .clamp(0.14, 1.0 - leftPct));
                                                return Container(
                                                  height: 6,
                                                  decoration: BoxDecoration(
                                                    color: const Color(0x26FFFFFF),
                                                    borderRadius: BorderRadius.circular(3),
                                                  ),
                                                  child: Stack(
                                                    children: [
                                                      Positioned(
                                                        left: leftPct * w,
                                                        width: widthPct * w,
                                                        top: 0,
                                                        bottom: 0,
                                                        child: Container(
                                                          decoration: BoxDecoration(
                                                            borderRadius: BorderRadius.circular(3),
                                                            gradient: const LinearGradient(
                                                              colors: [
                                                                Color(0xFF7DD3FC),
                                                                Color(0xFFFBBF24),
                                                                Color(0xFFFB923C),
                                                              ],
                                                            ),
                                                          ),
                                                        ),
                                                      ),
                                                    ],
                                                  ),
                                                );
                                              },
                                            ),
                                          ),
                                          const SizedBox(width: 8),
                                          SizedBox(
                                            width: 30,
                                            child: Text(
                                              '${day.tempMaxC}°',
                                              textAlign: TextAlign.right,
                                              style: const TextStyle(
                                                fontSize: 13,
                                                fontWeight: FontWeight.w700,
                                                color: Colors.white,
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
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ConditionIcon extends StatelessWidget {
  final WeatherConditionKind condition;
  final bool isDay;
  final double size;

  const _ConditionIcon({
    required this.condition,
    required this.isDay,
    this.size = 16,
  });

  @override
  Widget build(BuildContext context) {
    switch (condition) {
      case WeatherConditionKind.storm:
        return Icon(Icons.thunderstorm_rounded, size: size, color: const Color(0xFFFCD34D));
      case WeatherConditionKind.rain:
        return Icon(Icons.grain_rounded, size: size, color: const Color(0xFF7DD3FC));
      case WeatherConditionKind.fog:
        return Icon(Icons.foggy, size: size, color: const Color(0xFFE2E8F0));
      case WeatherConditionKind.cloudy:
        return Icon(Icons.cloud_rounded, size: size, color: const Color(0xFFE2E8F0));
      case WeatherConditionKind.partlyCloudy:
        return Icon(
          isDay ? Icons.wb_cloudy_rounded : Icons.nights_stay_rounded,
          size: size,
          color: const Color(0xFFFDE68A),
        );
      case WeatherConditionKind.clear:
        return Icon(
          isDay ? Icons.wb_sunny_rounded : Icons.nights_stay_rounded,
          size: size,
          color: isDay ? const Color(0xFFFDE047) : const Color(0xFFE2E8F0),
        );
    }
  }
}

class _SkyPainter extends CustomPainter {
  final double timeSec;
  final WeatherConditionKind condition;
  final bool isDay;
  final int cloudCoverPct;
  final int windSpeedKmh;
  final double precipMm;

  _SkyPainter({
    required this.timeSec,
    required this.condition,
    required this.isDay,
    required this.cloudCoverPct,
    required this.windSpeedKmh,
    required this.precipMm,
  });

  List<Color> _skyColors() {
    if (!isDay) {
      switch (condition) {
        case WeatherConditionKind.storm:
          return const [Color(0xFF070B18), Color(0xFF131B31), Color(0xFF232F48)];
        case WeatherConditionKind.rain:
          return const [Color(0xFF0B1224), Color(0xFF1A2742), Color(0xFF2E3F5C)];
        case WeatherConditionKind.fog:
          return const [Color(0xFF131D2F), Color(0xFF24344D), Color(0xFF425570)];
        case WeatherConditionKind.cloudy:
          return const [Color(0xFF0E172A), Color(0xFF1D2D4B), Color(0xFF354B6E)];
        default:
          return const [Color(0xFF0B1936), Color(0xFF183366), Color(0xFF315794)];
      }
    }
    switch (condition) {
      case WeatherConditionKind.storm:
        return const [Color(0xFF1E293B), Color(0xFF334155), Color(0xFF475569)];
      case WeatherConditionKind.rain:
        return const [Color(0xFF2B4562), Color(0xFF446384), Color(0xFF6B88A6)];
      case WeatherConditionKind.fog:
        return const [Color(0xFF567593), Color(0xFF7C99B4), Color(0xFFAEBFD1)];
      case WeatherConditionKind.cloudy:
        return const [Color(0xFF326395), Color(0xFF5688BA), Color(0xFF8DB4D8)];
      case WeatherConditionKind.partlyCloudy:
        return const [Color(0xFF1668C4), Color(0xFF378EE0), Color(0xFF85BEF0)];
      case WeatherConditionKind.clear:
        return const [Color(0xFF0F5EC2), Color(0xFF2684DE), Color(0xFF7EC0F5)];
    }
  }

  @override
  void paint(Canvas canvas, Size size) {
    final colors = _skyColors();
    final bgPaint = Paint()
      ..shader = LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: colors,
        stops: const [0.0, 0.55, 1.0],
      ).createShader(Offset.zero & size);
    canvas.drawRect(Offset.zero & size, bgPaint);

    // Night twinkling stars
    if (!isDay && (condition == WeatherConditionKind.clear || condition == WeatherConditionKind.partlyCloudy)) {
      final starPaint = Paint();
      for (int i = 0; i < 36; i++) {
        final sx = ((i * 97 + 13) % 100) / 100.0 * size.width;
        final sy = ((i * 53 + 7) % 62) / 100.0 * size.height;
        final pulse = 0.35 + 0.65 * (0.5 + 0.5 * math.sin(timeSec * 1.4 + i));
        starPaint.color = Colors.white.withValues(alpha: pulse * 0.85);
        canvas.drawCircle(Offset(sx, sy), (i % 3 == 0 ? 1.5 : 0.9), starPaint);
      }
    }

    // Sun / Moon glow
    final celestialX = size.width * 0.78;
    final celestialY = size.height * 0.28;
    final glowRadius = isDay ? 74.0 : 54.0;
    final glowPaint = Paint()
      ..shader = RadialGradient(
        colors: [
          isDay ? const Color(0x70FFE296) : const Color(0x55DCEBFF),
          Colors.transparent,
        ],
      ).createShader(Rect.fromCircle(center: Offset(celestialX, celestialY), radius: glowRadius));
    canvas.drawCircle(Offset(celestialX, celestialY), glowRadius, glowPaint);

    final discPaint = Paint()
      ..color = isDay ? const Color(0xFFFFF7D6) : const Color(0xFFF8FAFC);
    canvas.drawCircle(Offset(celestialX, celestialY), isDay ? 20 : 14, discPaint);

    // Multi-layered drifting soft cumulus clouds
    final cloudCount = (cloudCoverPct / 15).ceil().clamp(2, 8);
    final windFactor = 0.6 + (windSpeedKmh / 24.0);
    for (int i = 0; i < cloudCount; i++) {
      final cw = 90.0 + (i % 3) * 44.0;
      final speed = (8.0 + (i % 4) * 5.0) * windFactor;
      final totalSpan = size.width + cw * 1.6;
      final cx = ((i * 130.0 + timeSec * speed) % totalSpan) - cw * 0.8;
      final cy = size.height * (0.24 + (i % 3) * 0.22) + math.sin(timeSec * 0.5 + i) * 3.0;
      final cloudAlpha = (!isDay ? 0.32 : 0.72) * (0.65 + (i % 3) * 0.12);

      final cloudColor = isDay
          ? Colors.white.withValues(alpha: cloudAlpha.clamp(0.2, 0.88))
          : const Color(0xFFC7D6EE).withValues(alpha: cloudAlpha.clamp(0.15, 0.45));

      final paint = Paint()
        ..color = cloudColor
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 8);

      final r = cw * 0.22;
      canvas.drawCircle(Offset(cx, cy), r * 1.05, paint);
      canvas.drawCircle(Offset(cx - r * 0.85, cy + r * 0.22), r * 0.82, paint);
      canvas.drawCircle(Offset(cx + r * 0.85, cy + r * 0.20), r * 0.86, paint);
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          Rect.fromCenter(center: Offset(cx, cy + r * 0.4), width: cw * 0.88, height: r * 0.9),
          Radius.circular(r * 0.45),
        ),
        paint,
      );
    }

    // Rain streaks if raining or stormy
    if (condition == WeatherConditionKind.rain ||
        condition == WeatherConditionKind.storm ||
        precipMm > 0.2) {
      final rainPaint = Paint()
        ..color = const Color(0x88BAE6FD)
        ..strokeWidth = 1.25
        ..strokeCap = StrokeCap.round;
      const dropCount = 34;
      for (int i = 0; i < dropCount; i++) {
        final rx = ((i * 47 + timeSec * 22) % (size.width + 40)) - 20;
        final ry = ((i * 39 + timeSec * 190) % (size.height + 30)) - 15;
        canvas.drawLine(Offset(rx, ry), Offset(rx - 3, ry + 11), rainPaint);
      }
    }
  }

  @override
  bool shouldRepaint(covariant _SkyPainter old) => true;
}
