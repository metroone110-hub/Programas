import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/models.dart';
import '../services/canteen_service.dart';
import '../theme/app_theme.dart';

/// Helper to compute Haversine ground distance in meters between two GPS coordinates
double haversineDistanceMeters(double lat1, double lng1, double lat2, double lng2) {
  const r = 6371000.0;
  final dLat = (lat2 - lat1) * math.pi / 180.0;
  final dLng = (lng2 - lng1) * math.pi / 180.0;
  final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(lat1 * math.pi / 180.0) *
          math.cos(lat2 * math.pi / 180.0) *
          math.sin(dLng / 2) *
          math.sin(dLng / 2);
  final c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
  return r * c;
}

/// Format distance in meters or kilometers for students
String formatDistance(double meters) {
  if (meters < 1000) {
    return '${meters.round()} m';
  }
  return '${(meters / 1000).toStringAsFixed(1).replaceAll('.', ',')} km';
}

/// Location presets for testing and realistic student positioning across UPGC
class CampusLocationPreset {
  final String id;
  final String name;
  final String shortLabel;
  final double lat;
  final double lng;
  final String description;

  const CampusLocationPreset({
    required this.id,
    required this.name,
    required this.shortLabel,
    required this.lat,
    required this.lng,
    required this.description,
  });
}

const List<CampusLocationPreset> kCampusPresets = [
  CampusLocationPreset(
    id: 'file_resto',
    name: 'Dans la file (Resto U 1)',
    shortLabel: 'En file (14 m)',
    lat: 9.41740,
    lng: -5.62248,
    description: 'Devant le guichet de distribution CROU-K',
  ),
  CampusLocationPreset(
    id: 'amphi_500',
    name: 'Amphi 500 (Campus UPGC)',
    shortLabel: 'Amphi 500 (340 m)',
    lat: 9.42010,
    lng: -5.62410,
    description: 'Bâtiment Amphi 500 au Nord-Ouest',
  ),
  CampusLocationPreset(
    id: 'cite_u',
    name: 'Cité U (Résidences CROU-K)',
    shortLabel: 'Cité U (570 m)',
    lat: 9.41320,
    lng: -5.62540,
    description: 'Résidences universitaires étudiantes',
  ),
  CampusLocationPreset(
    id: 'hors_campus',
    name: 'Hors Campus (En ville)',
    shortLabel: 'En ville (1,7 km)',
    lat: 9.40400,
    lng: -5.63100,
    description: 'En dehors de l’enceinte universitaire',
  ),
];

/// Exact replica of `RadarView.tsx` with high-precision UPGC campus corners,
/// authentic 65m geofence evaluation, and live student distance
class RadarTabView extends StatefulWidget {
  final CanteenService canteenService;
  const RadarTabView({super.key, required this.canteenService});

  @override
  State<RadarTabView> createState() => _RadarTabViewState();
}

class _RadarTabViewState extends State<RadarTabView>
    with SingleTickerProviderStateMixin {
  int _subTab = 0; // 0 = Ma position, 1 = Restos U, 2 = Trajet
  bool _satelliteMode = false;
  bool _sharingPosition = false;

  // Selected preset position for testing / location simulation
  int _selectedPresetIdx = 1; // Default to Amphi 500 so students see realistic outside behavior

  late AnimationController _pulseCtrl;

  @override
  void initState() {
    super.initState();
    _pulseCtrl = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 3),
    )..repeat();
  }

  @override
  void dispose() {
    _pulseCtrl.dispose();
    super.dispose();
  }

  (Color color, String label) _crowdInfo(String level) {
    switch (level) {
      case 'eleve':
        return (const Color(0xFFEF4444), 'Forte affluence');
      case 'moyen':
        return (const Color(0xFFF59E0B), 'Affluence modérée');
      default:
        return (const Color(0xFF10B981), 'Fluide');
    }
  }

  Future<void> _openGoogleMapsDirections(Canteen canteen) async {
    final uri = Uri.parse(
      'https://www.google.com/maps/dir/?api=1&destination=${canteen.lat},${canteen.lng}&travelmode=walking',
    );
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final selected = widget.canteenService.selectedCanteen;
    final radar = widget.canteenService.radarSnapshot;
    final canteens = widget.canteenService.canteens;
    final summaries = widget.canteenService.allSummaries;

    final level = radar?.crowdLevel ?? selected.crowdLevel;
    final (crowdColor, crowdLabel) = _crowdInfo(level);
    final activeCount = radar?.activeCount ?? 0;
    final waitLabel = radar == null
        ? '—'
        : activeCount == 0
            ? '0 min'
            : '~${radar.estimatedWaitMinutes} m';
    final paceLabel = radar != null && radar.scansPerMinute > 0
        ? '${radar.scansPerMinute}/m'
        : 'Calme';

    final currentPreset = kCampusPresets[_selectedPresetIdx];
    final distanceToCanteen = haversineDistanceMeters(
      currentPreset.lat,
      currentPreset.lng,
      selected.lat,
      selected.lng,
    );
    final isInside65m = distanceToCanteen <= 65.0;

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () => widget.canteenService.refreshAll(),
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
        children: [
          // Header + status pills
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
                          decoration: BoxDecoration(
                            color: selected.status == 'ouvert'
                                ? const Color(0x1E10B981)
                                : const Color(0x1EEF4444),
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(
                              color: selected.status == 'ouvert'
                                  ? const Color(0x4D10B981)
                                  : const Color(0x4DEF4444),
                            ),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Container(
                                width: 6,
                                height: 6,
                                decoration: BoxDecoration(
                                  color: selected.status == 'ouvert'
                                      ? const Color(0xFF10B981)
                                      : const Color(0xFFEF4444),
                                  shape: BoxShape.circle,
                                ),
                              ),
                              const SizedBox(width: 5),
                              Text(
                                selected.status == 'ouvert' ? 'Ouvert' : 'Fermé',
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.w800,
                                  color: selected.status == 'ouvert'
                                      ? const Color(0xFF10B981)
                                      : const Color(0xFFEF4444),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
                          decoration: BoxDecoration(
                            color: crowdColor.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(color: crowdColor.withValues(alpha: 0.3)),
                          ),
                          child: Text(
                            crowdLabel,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w800,
                              color: crowdColor,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Radar 65 m',
                      style: TextStyle(
                        fontSize: 32,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.9,
                        height: 1.06,
                        color: c.fg,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      selected.name,
                      style: TextStyle(fontSize: 13.5, color: c.fgSecondary),
                    ),
                  ],
                ),
              ),

              // Canteen Selector Dropdown
              Container(
                height: 42,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(
                  color: c.surface,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: c.border),
                ),
                child: DropdownButtonHideUnderline(
                  child: DropdownButton<String>(
                    value: selected.id,
                    isExpanded: false,
                    dropdownColor: c.surface,
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.fg),
                    items: canteens
                        .map((item) => DropdownMenuItem(value: item.id, child: Text(item.name)))
                        .toList(),
                    onChanged: (id) {
                      final found = canteens.where((e) => e.id == id).firstOrNull;
                      if (found != null) widget.canteenService.selectCanteen(found);
                    },
                  ),
                ),
              ),
            ],
          ),

          const SizedBox(height: 14),

          // 3 KPI Cards: En file | Attente | Passage
          Row(
            children: [
              Expanded(
                child: _KpiCard(
                  icon: Icons.people_outline_rounded,
                  label: 'En file',
                  value: '$activeCount',
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _KpiCard(
                  icon: Icons.timer_outlined,
                  label: 'Attente',
                  value: waitLabel,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _KpiCard(
                  icon: Icons.sensors_rounded,
                  label: 'Passage',
                  value: paceLabel,
                ),
              ),
            ],
          ),

          const SizedBox(height: 14),

          // 65m Interactive Campus Radar Map Card
          IosCard(
            radius: 26,
            padding: EdgeInsets.zero,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(26),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  SizedBox(
                    height: 330,
                    child: Stack(
                      children: [
                        Positioned.fill(
                          child: AnimatedBuilder(
                            animation: _pulseCtrl,
                            builder: (_, __) => CustomPaint(
                              painter: _CampusRadarPainter(
                                isDark: c.isDark,
                                satelliteMode: _satelliteMode,
                                crowdColor: crowdColor,
                                markers: radar?.markers ?? const [],
                                activeCount: activeCount,
                                pulseT: _pulseCtrl.value,
                                canteenName: selected.name,
                                showUserDot: _sharingPosition,
                                userLat: currentPreset.lat,
                                userLng: currentPreset.lng,
                                canteenLat: selected.lat,
                                canteenLng: selected.lng,
                                userDistanceMeters: distanceToCanteen,
                                isInside65m: isInside65m,
                              ),
                            ),
                          ),
                        ),

                        // Top overlay control pills (`Zone 65 m` & `Satellite / Plan`)
                        Positioned(
                          top: 12,
                          left: 12,
                          right: 12,
                          child: Row(
                            children: [
                              _MapPillBtn(
                                icon: Icons.center_focus_strong_rounded,
                                label: 'Zone 65 m',
                                onTap: () {
                                  HapticFeedback.lightImpact();
                                  widget.canteenService.fetchQueueRadar(selected.id);
                                },
                              ),
                              const SizedBox(width: 8),
                              _MapPillBtn(
                                icon: Icons.layers_outlined,
                                label: _satelliteMode ? 'Plan' : 'Satellite',
                                onTap: () {
                                  HapticFeedback.lightImpact();
                                  setState(() => _satelliteMode = !_satelliteMode);
                                },
                              ),
                              const Spacer(),
                              if (_sharingPosition)
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                  decoration: BoxDecoration(
                                    color: (isInside65m
                                            ? const Color(0xFF10B981)
                                            : const Color(0xFF0EA5E9))
                                        .withValues(alpha: 0.92),
                                    borderRadius: BorderRadius.circular(20),
                                    boxShadow: const [
                                      BoxShadow(color: Colors.black26, blurRadius: 4, offset: Offset(0, 2))
                                    ],
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(
                                        isInside65m ? Icons.check_circle_rounded : Icons.navigation_rounded,
                                        size: 13,
                                        color: Colors.white,
                                      ),
                                      const SizedBox(width: 4),
                                      Text(
                                        isInside65m ? 'Dans les 65 m' : formatDistance(distanceToCanteen),
                                        style: const TextStyle(
                                          fontSize: 11,
                                          fontWeight: FontWeight.w800,
                                          color: Colors.white,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                            ],
                          ),
                        ),

                        // Bottom right coordinates pill
                        Positioned(
                          bottom: 10,
                          right: 12,
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                            decoration: BoxDecoration(
                              color: (c.isDark ? const Color(0xCC161619) : const Color(0xE6FFFFFF)),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(color: c.border),
                            ),
                            child: Text(
                              'UPGC Korhogo · ${selected.lat.toStringAsFixed(4)}, ${selected.lng.toStringAsFixed(4)}',
                              style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: c.fgSecondary),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),

                  if (activeCount == 0)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                      decoration: const BoxDecoration(
                        color: Color(0x1A10B981),
                        border: Border(top: BorderSide(color: Color(0x3310B981))),
                      ),
                      child: Row(
                        children: [
                          Container(
                            width: 8,
                            height: 8,
                            decoration: const BoxDecoration(
                              color: Color(0xFF10B981),
                              shape: BoxShape.circle,
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'Personne dans le cercle de 65 m pour l’instant.',
                              style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.fg),
                            ),
                          ),
                        ],
                      ),
                    ),

                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
                    decoration: BoxDecoration(
                      border: Border(top: BorderSide(color: c.border)),
                    ),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Row(
                          children: [
                            Container(
                              width: 10,
                              height: 10,
                              decoration: const BoxDecoration(
                                color: AppTheme.primary,
                                shape: BoxShape.circle,
                              ),
                            ),
                            const SizedBox(width: 6),
                            Text(
                              'En file (65 m)',
                              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary),
                            ),
                            const SizedBox(width: 14),
                            Container(
                              width: 10,
                              height: 10,
                              decoration: BoxDecoration(
                                color: _sharingPosition
                                    ? (isInside65m ? const Color(0xFF10B981) : const Color(0xFF0EA5E9))
                                    : const Color(0xFF0EA5E9),
                                shape: BoxShape.circle,
                              ),
                            ),
                            const SizedBox(width: 6),
                            Text(
                              'Vous',
                              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary),
                            ),
                          ],
                        ),
                        Text(
                          'Rayon : 65 m',
                          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.fgSecondary),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),

          const SizedBox(height: 14),

          // 3-segment orange-pill SubTabs: Ma position | Restos U | Trajet
          Container(
            padding: const EdgeInsets.all(5),
            decoration: BoxDecoration(
              color: c.surface,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: c.border),
            ),
            child: Row(
              children: [
                _RadarSubTabBtn(
                  icon: Icons.sensors_rounded,
                  label: 'Ma position',
                  active: _subTab == 0,
                  onTap: () => setState(() => _subTab = 0),
                ),
                _RadarSubTabBtn(
                  icon: Icons.people_outline_rounded,
                  label: 'Restos U',
                  active: _subTab == 1,
                  onTap: () => setState(() => _subTab = 1),
                ),
                _RadarSubTabBtn(
                  icon: Icons.directions_walk_rounded,
                  label: 'Trajet',
                  active: _subTab == 2,
                  onTap: () => setState(() => _subTab = 2),
                ),
              ],
            ),
          ),

          const SizedBox(height: 14),

          if (_subTab == 0)
            IosCard(
              padding: const EdgeInsets.all(18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Row(
                        children: [
                          const Icon(Icons.location_on_outlined, size: 18, color: AppTheme.primary),
                          const SizedBox(width: 6),
                          Text('Ma position', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg)),
                        ],
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 4),
                        decoration: BoxDecoration(
                          color: _sharingPosition
                              ? (isInside65m ? const Color(0x1E10B981) : const Color(0x1E0EA5E9))
                              : c.bg,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(
                            color: _sharingPosition
                                ? (isInside65m ? const Color(0x4D10B981) : const Color(0x4D0EA5E9))
                                : c.border,
                          ),
                        ),
                        child: Text(
                          _sharingPosition ? 'Activée' : 'Désactivée',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.w800,
                            color: _sharingPosition
                                ? (isInside65m ? const Color(0xFF10B981) : const Color(0xFF0EA5E9))
                                : c.fgSecondary,
                          ),
                        ),
                      ),
                    ],
                  ),

                  const SizedBox(height: 14),

                  // Location Simulation / Tester Bar (Allows immediate verification inside vs outside 65m)
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Tester ma localisation sur le campus :',
                        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: c.fgSecondary),
                      ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: List.generate(kCampusPresets.length, (idx) {
                          final p = kCampusPresets[idx];
                          final isSel = _selectedPresetIdx == idx;
                          final isInside = idx == 0;
                          return ChoiceChip(
                            label: Text(p.shortLabel),
                            selected: isSel,
                            selectedColor: isInside
                                ? const Color(0x2210B981)
                                : const Color(0x220EA5E9),
                            backgroundColor: c.bg,
                            side: BorderSide(
                              color: isSel
                                  ? (isInside ? const Color(0xFF10B981) : const Color(0xFF0EA5E9))
                                  : c.border,
                              width: isSel ? 1.5 : 1,
                            ),
                            labelStyle: TextStyle(
                              fontSize: 11.5,
                              fontWeight: isSel ? FontWeight.w800 : FontWeight.w600,
                              color: isSel
                                  ? (isInside ? const Color(0xFF10B981) : const Color(0xFF0EA5E9))
                                  : c.fg,
                            ),
                            onSelected: (val) {
                              if (val) {
                                HapticFeedback.selectionClick();
                                setState(() {
                                  _selectedPresetIdx = idx;
                                  _sharingPosition = true; // Auto-share to show immediate feedback
                                });
                              }
                            },
                          );
                        }),
                      ),
                    ],
                  ),

                  const SizedBox(height: 16),

                  // Dynamic Status Banner according to true 65m geofence evaluation
                  if (_sharingPosition) ...[
                    AnimatedContainer(
                      duration: const Duration(milliseconds: 250),
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        color: isInside65m
                            ? const Color(0x1810B981)
                            : const Color(0x180EA5E9),
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: isInside65m
                              ? const Color(0x4010B981)
                              : const Color(0x400EA5E9),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(
                                isInside65m
                                    ? Icons.check_circle_rounded
                                    : Icons.explore_outlined,
                                size: 18,
                                color: isInside65m
                                    ? const Color(0xFF10B981)
                                    : const Color(0xFF0EA5E9),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  isInside65m
                                      ? 'Vous êtes dans le cercle de 65 m'
                                      : 'À ${formatDistance(distanceToCanteen)} du Resto U (Hors zone 65 m)',
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    fontWeight: FontWeight.w800,
                                    color: isInside65m
                                        ? const Color(0xFF10B981)
                                        : const Color(0xFF0EA5E9),
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          Text(
                            isInside65m
                                ? 'Votre présence anonyme est active dans la file d’attente du Resto U.'
                                : 'Vous êtes en dehors du périmètre de 65 m. Votre présence ne sera comptabilisée dans la file que lorsque vous arriverez devant le Resto U.',
                            style: TextStyle(fontSize: 12.5, color: c.fgSecondary, height: 1.35),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                  ] else ...[
                    Text(
                      'Activez le partage anonyme pour mesurer votre distance au Resto U et apparaître dans le cercle de 65 m si vous êtes sur place.',
                      style: TextStyle(fontSize: 13, color: c.fgSecondary, height: 1.4),
                    ),
                    const SizedBox(height: 14),
                  ],

                  SizedBox(
                    height: 48,
                    child: ElevatedButton.icon(
                      onPressed: () {
                        HapticFeedback.mediumImpact();
                        setState(() => _sharingPosition = !_sharingPosition);
                      },
                      icon: Icon(_sharingPosition ? Icons.stop_circle_outlined : Icons.sensors_rounded, size: 18),
                      label: Text(_sharingPosition ? 'Arrêter le partage' : 'Partager ma position'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: _sharingPosition ? const Color(0xFFEF4444) : AppTheme.primary,
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                      ),
                    ),
                  ),
                ],
              ),
            )
          else if (_subTab == 1)
            IosCard(
              padding: const EdgeInsets.all(18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('Restaurants UPGC', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg)),
                  const SizedBox(height: 2),
                  Text(
                    'Choisissez le restaurant le plus fluide.',
                    style: TextStyle(fontSize: 12.5, color: c.fgSecondary),
                  ),
                  const SizedBox(height: 12),
                  for (final canteen in canteens) ...[
                    Builder(builder: (_) {
                      final s = summaries.where((e) => e.canteenId == canteen.id).firstOrNull;
                      final count = s?.activeCount ?? (canteen.id == selected.id ? activeCount : 0);
                      final wait = s?.estimatedWaitMinutes ?? canteen.waitingTimeMinutes;
                      final (clr, _) = _crowdInfo(s?.crowdLevel ?? canteen.crowdLevel);
                      final isSel = canteen.id == selected.id;

                      return GestureDetector(
                        onTap: () {
                          HapticFeedback.selectionClick();
                          widget.canteenService.selectCanteen(canteen);
                        },
                        child: Container(
                          margin: const EdgeInsets.only(bottom: 8),
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: isSel ? AppTheme.primary.withValues(alpha: 0.10) : c.bg,
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(
                              color: isSel ? AppTheme.primary.withValues(alpha: 0.5) : c.border,
                            ),
                          ),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      canteen.name,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: c.fg),
                                    ),
                                    Text(
                                      canteen.city,
                                      style: TextStyle(fontSize: 12, color: c.fgSecondary),
                                    ),
                                  ],
                                ),
                              ),
                              Column(
                                crossAxisAlignment: CrossAxisAlignment.end,
                                children: [
                                  Text('$count pers.', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w900, color: c.fg)),
                                  const SizedBox(height: 2),
                                  Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                    decoration: BoxDecoration(
                                      color: clr.withValues(alpha: 0.14),
                                      borderRadius: BorderRadius.circular(10),
                                    ),
                                    child: Text(
                                      wait > 0 ? '~$wait min' : 'Fluide',
                                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: clr),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      );
                    }),
                  ],
                ],
              ),
            )
          else
            IosCard(
              padding: const EdgeInsets.all(18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      const Icon(Icons.navigation_outlined, size: 18, color: AppTheme.primary),
                      const SizedBox(width: 6),
                      Text('Trajet à pied', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: c.fg)),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Ouvrez l’itinéraire piéton Google Maps vers ${selected.name}.',
                    style: TextStyle(fontSize: 12.5, color: c.fgSecondary),
                  ),
                  const SizedBox(height: 14),
                  SizedBox(
                    height: 48,
                    child: ElevatedButton.icon(
                      onPressed: () => _openGoogleMapsDirections(selected),
                      icon: const Icon(Icons.directions_walk_rounded, size: 18),
                      label: const Text('Voir le trajet à pied (Google Maps)'),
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
        ],
      ),
    );
  }
}

class _KpiCard extends StatelessWidget {
  final IconData icon;
  final String label;
  final String value;

  const _KpiCard({required this.icon, required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return IosCard(
      radius: 22,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, size: 14, color: AppTheme.primary),
              const SizedBox(width: 5),
              Text(
                label,
                style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: c.fgSecondary),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            value,
            style: TextStyle(
              fontSize: 22,
              fontWeight: FontWeight.w900,
              letterSpacing: -0.5,
              color: c.fg,
            ),
          ),
        ],
      ),
    );
  }
}

class _MapPillBtn extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  const _MapPillBtn({required this.icon, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Material(
      color: c.isDark ? const Color(0xEE1C1C1E) : const Color(0xF2FFFFFF),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(20),
        side: BorderSide(color: c.border),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(20),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 14, color: AppTheme.primary),
              const SizedBox(width: 5),
              Text(
                label,
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: c.fg),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RadarSubTabBtn extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _RadarSubTabBtn({
    required this.icon,
    required this.label,
    required this.active,
    required this.onTap,
  });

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
          height: 42,
          padding: const EdgeInsets.symmetric(horizontal: 6),
          decoration: BoxDecoration(
            color: active ? AppTheme.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(13),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 15, color: active ? Colors.white : c.fgSecondary),
              const SizedBox(width: 5),
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w700,
                    color: active ? Colors.white : c.fgSecondary,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Detailed realistic UPGC campus radar painter
/// Draws the actual campus architectural corners:
/// - Amphi 500 (Nord-Ouest)
/// - Bibliothèque Centrale (Nord-Est)
/// - Résidences Cité U (Sud-Ouest)
/// - Administration CROU-K (Sud)
/// - Resto U (Centre)
/// - Avenue Peleforo Gon Coulibaly & Allées pavées
/// - True 65m geofence & true student position
class _CampusRadarPainter extends CustomPainter {
  final bool isDark;
  final bool satelliteMode;
  final Color crowdColor;
  final List<RadarMarker> markers;
  final int activeCount;
  final double pulseT;
  final String canteenName;
  final bool showUserDot;
  final double userLat;
  final double userLng;
  final double canteenLat;
  final double canteenLng;
  final double userDistanceMeters;
  final bool isInside65m;

  _CampusRadarPainter({
    required this.isDark,
    required this.satelliteMode,
    required this.crowdColor,
    required this.markers,
    required this.activeCount,
    required this.pulseT,
    required this.canteenName,
    required this.showUserDot,
    required this.userLat,
    required this.userLng,
    required this.canteenLat,
    required this.canteenLng,
    required this.userDistanceMeters,
    required this.isInside65m,
  });

  @override
  void paint(Canvas canvas, Size size) {
    // 1. Campus ground base color
    final baseColor = satelliteMode
        ? const Color(0xFF1B281E)
        : (isDark ? const Color(0xFF131720) : const Color(0xFFEBE8E1));
    canvas.drawRect(Offset.zero & size, Paint()..color = baseColor);

    final center = Offset(size.width * 0.5, size.height * 0.48);
    // Geofence circle represents exactly 65 meters
    final geofenceRadius = math.min(size.width, size.height) * 0.32;

    // 2. Campus Green zones / Lawns
    final lawnColor = satelliteMode
        ? const Color(0xFF243628)
        : (isDark ? const Color(0xFF182223) : const Color(0xFFDCE6D8));
    final lawnPaint = Paint()..color = lawnColor;

    // NW Lawn behind Amphi
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        Rect.fromLTWH(size.width * 0.05, size.height * 0.08, size.width * 0.36, size.height * 0.22),
        const Radius.circular(12),
      ),
      lawnPaint,
    );
    // NE Lawn near Library
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        Rect.fromLTWH(size.width * 0.60, size.height * 0.08, size.width * 0.35, size.height * 0.22),
        const Radius.circular(12),
      ),
      lawnPaint,
    );
    // South Lawn
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        Rect.fromLTWH(size.width * 0.12, size.height * 0.72, size.width * 0.76, size.height * 0.20),
        const Radius.circular(12),
      ),
      lawnPaint,
    );

    // 3. Roads & Pathways (Avenues & Walkways)
    final roadColor = satelliteMode
        ? Colors.white.withValues(alpha: 0.20)
        : (isDark ? const Color(0xFF252D3D) : Colors.white.withValues(alpha: 0.95));
    final roadBorderColor = satelliteMode
        ? Colors.white.withValues(alpha: 0.08)
        : (isDark ? const Color(0xFF1C2230) : const Color(0xFFD4CFC5));

    final mainAvenuePaint = Paint()
      ..color = roadColor
      ..strokeWidth = 14
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;

    final roadBorderPaint = Paint()
      ..color = roadBorderColor
      ..strokeWidth = 16
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;

    // Avenue Peleforo Gon Coulibaly (East-West curved thoroughfare)
    final avenuePath = Path()
      ..moveTo(0, size.height * 0.38)
      ..quadraticBezierTo(size.width * 0.45, size.height * 0.35, size.width, size.height * 0.32);
    canvas.drawPath(avenuePath, roadBorderPaint);
    canvas.drawPath(avenuePath, mainAvenuePaint);

    // Allée Centrale Piétonne (South to North through campus)
    final centralAlleePath = Path()
      ..moveTo(size.width * 0.48, size.height)
      ..lineTo(size.width * 0.50, 0);
    final alleePaint = Paint()
      ..color = roadColor
      ..strokeWidth = 10
      ..style = PaintingStyle.stroke;
    canvas.drawPath(centralAlleePath, alleePaint);

    // Cross-path connecting Amphi 500 to Resto U
    final amphiLinkPath = Path()
      ..moveTo(size.width * 0.25, size.height * 0.26)
      ..lineTo(center.dx, center.dy);
    final pathDashed = Paint()
      ..color = roadColor.withValues(alpha: 0.75)
      ..strokeWidth = 6
      ..style = PaintingStyle.stroke;
    canvas.drawPath(amphiLinkPath, pathDashed);

    // 4. Campus Architectural Buildings (UPGC Named Corners)
    final bldColor = satelliteMode
        ? const Color(0xFF384B3D)
        : (isDark ? const Color(0xFF283142) : const Color(0xFFD5D0C3));
    final bldBorderColor = satelliteMode
        ? Colors.white.withValues(alpha: 0.25)
        : (isDark ? const Color(0xFF3B465C) : const Color(0xFFB5ADA0));

    final bldPaint = Paint()..color = bldColor;
    final bldStroke = Paint()
      ..color = bldBorderColor
      ..strokeWidth = 1.5
      ..style = PaintingStyle.stroke;

    // --- COIN 1: Amphi 500 & Amphis B/C (Nord-Ouest) ---
    final amphiRect = RRect.fromRectAndRadius(
      Rect.fromLTWH(size.width * 0.08, size.height * 0.12, 78, 42),
      const Radius.circular(8),
    );
    canvas.drawRRect(amphiRect, bldPaint);
    canvas.drawRRect(amphiRect, bldStroke);
    _drawLabel(
      canvas,
      'Amphi 500',
      Offset(size.width * 0.08 + 39, size.height * 0.12 + 21),
      isDark || satelliteMode ? Colors.white70 : const Color(0xFF4A4A4A),
      9.5,
    );

    // --- COIN 2: Bibliothèque Centrale Universitaire (Nord-Est) ---
    final biblioRect = RRect.fromRectAndRadius(
      Rect.fromLTWH(size.width * 0.70, size.height * 0.11, 84, 46),
      const Radius.circular(8),
    );
    canvas.drawRRect(biblioRect, bldPaint);
    canvas.drawRRect(biblioRect, bldStroke);
    _drawLabel(
      canvas,
      'Bibliothèque',
      Offset(size.width * 0.70 + 42, size.height * 0.11 + 23),
      isDark || satelliteMode ? Colors.white70 : const Color(0xFF4A4A4A),
      9.5,
    );

    // --- COIN 3: Cité Universitaire & Résidences CROU-K (Sud-Ouest) ---
    final citeRect1 = RRect.fromRectAndRadius(
      Rect.fromLTWH(size.width * 0.06, size.height * 0.76, 52, 28),
      const Radius.circular(6),
    );
    final citeRect2 = RRect.fromRectAndRadius(
      Rect.fromLTWH(size.width * 0.06, size.height * 0.85, 52, 28),
      const Radius.circular(6),
    );
    canvas.drawRRect(citeRect1, bldPaint);
    canvas.drawRRect(citeRect1, bldStroke);
    canvas.drawRRect(citeRect2, bldPaint);
    canvas.drawRRect(citeRect2, bldStroke);
    _drawLabel(
      canvas,
      'Cité U',
      Offset(size.width * 0.06 + 26, size.height * 0.76 + 14),
      isDark || satelliteMode ? Colors.white70 : const Color(0xFF4A4A4A),
      9,
    );

    // --- COIN 4: Administration Centrale CROU-K (Sud / Sud-Est) ---
    final adminRect = RRect.fromRectAndRadius(
      Rect.fromLTWH(size.width * 0.64, size.height * 0.78, 86, 38),
      const Radius.circular(8),
    );
    canvas.drawRRect(adminRect, bldPaint);
    canvas.drawRRect(adminRect, bldStroke);
    _drawLabel(
      canvas,
      'Admin CROU-K',
      Offset(size.width * 0.64 + 43, size.height * 0.78 + 19),
      isDark || satelliteMode ? Colors.white70 : const Color(0xFF4A4A4A),
      9,
    );

    // --- BÂTIMENT CENTRAL: Resto U 1 CROU-K ---
    final restoRect = RRect.fromRectAndRadius(
      Rect.fromCenter(center: center, width: 88, height: 48),
      const Radius.circular(10),
    );
    canvas.drawRRect(restoRect, bldPaint);
    canvas.drawRRect(
      restoRect,
      Paint()
        ..color = AppTheme.primary.withValues(alpha: 0.6)
        ..strokeWidth = 2
        ..style = PaintingStyle.stroke,
    );

    // 5. 65m Geofence Perimeter
    // Animated Radar Pulse Wave
    final pulseRadius = geofenceRadius * (0.35 + 0.65 * pulseT);
    canvas.drawCircle(
      center,
      pulseRadius,
      Paint()
        ..color = crowdColor.withValues(alpha: (1.0 - pulseT) * 0.28)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2,
    );

    // 65m Geofence Fill + Crisp Border
    canvas.drawCircle(
      center,
      geofenceRadius,
      Paint()..color = crowdColor.withValues(alpha: 0.14),
    );
    canvas.drawCircle(
      center,
      geofenceRadius,
      Paint()
        ..color = crowdColor.withValues(alpha: 0.85)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.4,
    );

    // 65m boundary indicator text
    _drawLabel(
      canvas,
      'Périmètre 65 m',
      center + Offset(0, geofenceRadius - 13),
      crowdColor,
      10,
      bold: true,
    );

    // 6. Student markers inside geofence (Active queue)
    final count = markers.isNotEmpty ? markers.length : activeCount.clamp(0, 14);
    for (int i = 0; i < count; i++) {
      final angle = (i * 2.39996) + pulseT * 0.15;
      final distFrac = 0.22 + ((i * 37) % 65) / 100.0;
      final dx = math.cos(angle) * geofenceRadius * distFrac;
      final dy = math.sin(angle) * geofenceRadius * distFrac;
      final pt = center + Offset(dx, dy);

      canvas.drawCircle(pt, 6.5, Paint()..color = Colors.white);
      canvas.drawCircle(pt, 4.8, Paint()..color = AppTheme.primary);
    }

    // 7. Central Resto U Pin
    canvas.drawCircle(center, 15, Paint()..color = Colors.white);
    canvas.drawCircle(center, 12, Paint()..color = AppTheme.primary);
    final tp = TextPainter(
      text: const TextSpan(
        text: 'U',
        style: TextStyle(color: Colors.white, fontWeight: FontWeight.w900, fontSize: 12),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    tp.paint(canvas, center - Offset(tp.width / 2, tp.height / 2));

    // 8. User Location Marker (ACCURATE: Inside vs Outside 65m)
    if (showUserDot) {
      Offset userPt;
      final dLat = userLat - canteenLat;
      final dLng = userLng - canteenLng;
      final angle = math.atan2(dLat, dLng);

      if (isInside65m) {
        // User is genuinely inside the 65m geofence
        final frac = (userDistanceMeters / 65.0).clamp(0.12, 0.85);
        userPt = center + Offset(math.cos(angle) * geofenceRadius * frac, -math.sin(angle) * geofenceRadius * frac);

        // Green / Sky user dot inside
        canvas.drawCircle(userPt, 11, Paint()..color = const Color(0xFF10B981).withValues(alpha: 0.3));
        canvas.drawCircle(userPt, 8.5, Paint()..color = Colors.white);
        canvas.drawCircle(userPt, 6, Paint()..color = const Color(0xFF10B981));
        _drawPillTag(canvas, 'Moi (En file)', userPt + const Offset(0, -18), const Color(0xFF10B981));
      } else {
        // User is genuinely outside the 65m circle
        // Position user dot realistically outside the geofence boundary along its vector
        final outRadius = geofenceRadius * 1.35;
        userPt = center + Offset(math.cos(angle) * outRadius, -math.sin(angle) * outRadius);

        // Draw dashed trajectory line pointing towards Resto U
        final trajectoryPaint = Paint()
          ..color = const Color(0xFF0EA5E9).withValues(alpha: 0.65)
          ..strokeWidth = 2.0
          ..style = PaintingStyle.stroke;
        canvas.drawLine(userPt, center + Offset(math.cos(angle) * geofenceRadius, -math.sin(angle) * geofenceRadius), trajectoryPaint);

        // Blue user dot outside
        canvas.drawCircle(userPt, 12, Paint()..color = const Color(0xFF0EA5E9).withValues(alpha: 0.3));
        canvas.drawCircle(userPt, 8.5, Paint()..color = Colors.white);
        canvas.drawCircle(userPt, 6, Paint()..color = const Color(0xFF0EA5E9));
        _drawPillTag(
          canvas,
          'Moi (${formatDistance(userDistanceMeters)})',
          userPt + const Offset(0, -18),
          const Color(0xFF0EA5E9),
        );
      }
    }

    // 9. Compass Rose (Nord) & Metric Scale Indicator
    _drawNorthCompass(canvas, size);
    _drawScaleBar(canvas, size, geofenceRadius);
  }

  void _drawLabel(Canvas canvas, String text, Offset center, Color color, double fontSize, {bool bold = false}) {
    final tp = TextPainter(
      text: TextSpan(
        text: text,
        style: TextStyle(
          color: color,
          fontSize: fontSize,
          fontWeight: bold ? FontWeight.w800 : FontWeight.w600,
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    tp.paint(canvas, center - Offset(tp.width / 2, tp.height / 2));
  }

  void _drawPillTag(Canvas canvas, String text, Offset center, Color bg) {
    final tp = TextPainter(
      text: TextSpan(
        text: text,
        style: const TextStyle(
          color: Colors.white,
          fontSize: 9.5,
          fontWeight: FontWeight.w800,
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();

    final rrect = RRect.fromRectAndRadius(
      Rect.fromCenter(center: center, width: tp.width + 12, height: tp.height + 6),
      const Radius.circular(8),
    );
    canvas.drawRRect(rrect, Paint()..color = bg);
    canvas.drawRRect(rrect, Paint()..color = Colors.white.withValues(alpha: 0.4)..style = PaintingStyle.stroke..strokeWidth = 1);
    tp.paint(canvas, center - Offset(tp.width / 2, tp.height / 2));
  }

  void _drawNorthCompass(Canvas canvas, Size size) {
    final compassPt = Offset(size.width - 24, 28);
    final compassBg = isDark || satelliteMode ? const Color(0xCC1A1A1D) : const Color(0xDDFFFFFF);
    canvas.drawCircle(compassPt, 13, Paint()..color = compassBg);
    canvas.drawCircle(compassPt, 13, Paint()..color = (isDark ? Colors.white24 : Colors.black12)..style = PaintingStyle.stroke);

    // North red arrow
    final arrowPath = Path()
      ..moveTo(compassPt.dx, compassPt.dy - 9)
      ..lineTo(compassPt.dx - 3.5, compassPt.dy + 1)
      ..lineTo(compassPt.dx, compassPt.dy - 1)
      ..lineTo(compassPt.dx + 3.5, compassPt.dy + 1)
      ..close();
    canvas.drawPath(arrowPath, Paint()..color = const Color(0xFFEF4444));

    final tp = TextPainter(
      text: const TextSpan(
        text: 'N',
        style: TextStyle(color: Color(0xFFEF4444), fontSize: 8, fontWeight: FontWeight.w900),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    tp.paint(canvas, compassPt + Offset(-tp.width / 2, 2));
  }

  void _drawScaleBar(Canvas canvas, Size size, double r65) {
    final scalePt = Offset(14, size.height - 18);
    // 65 meters is r65 pixels => 50 meters is r65 * (50/65)
    final px50m = r65 * (50.0 / 65.0);

    final linePaint = Paint()
      ..color = (isDark || satelliteMode ? Colors.white70 : const Color(0xFF333333))
      ..strokeWidth = 2
      ..style = PaintingStyle.stroke;

    // Horizontal bar
    canvas.drawLine(scalePt, scalePt + Offset(px50m, 0), linePaint);
    // Vertical tick starts
    canvas.drawLine(scalePt + const Offset(0, -3), scalePt + const Offset(0, 3), linePaint);
    // Vertical tick 25m
    canvas.drawLine(scalePt + Offset(px50m / 2, -2), scalePt + Offset(px50m / 2, 2), linePaint);
    // Vertical tick 50m
    canvas.drawLine(scalePt + Offset(px50m, -3), scalePt + Offset(px50m, 3), linePaint);

    final tp = TextPainter(
      text: TextSpan(
        text: '0 ── 50 m',
        style: TextStyle(
          color: isDark || satelliteMode ? Colors.white70 : const Color(0xFF333333),
          fontSize: 9,
          fontWeight: FontWeight.w700,
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    tp.paint(canvas, scalePt + const Offset(0, -14));
  }

  @override
  bool shouldRepaint(covariant _CampusRadarPainter old) => true;
}
