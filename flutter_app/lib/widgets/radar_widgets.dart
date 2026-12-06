import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/models.dart';
import '../services/canteen_service.dart';
import '../theme/app_theme.dart';

/// Exact replica of `RadarView.tsx` (status pills, 3 KPI cards, 65m geofence radar map canvas, and 3 orange-pill SubTabs)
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
                  ],
                ),
              ),
            ],
          ),

          if (canteens.length > 1) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 2),
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: c.border),
              ),
              child: DropdownButtonHideUnderline(
                child: DropdownButton<String>(
                  value: selected.id,
                  isExpanded: true,
                  dropdownColor: c.surface,
                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700, color: c.fg),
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
                    height: 310,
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
                              decoration: const BoxDecoration(
                                color: Color(0xFF0EA5E9),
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
                          color: _sharingPosition ? const Color(0x1E10B981) : c.bg,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(
                            color: _sharingPosition ? const Color(0x4D10B981) : c.border,
                          ),
                        ),
                        child: Text(
                          _sharingPosition ? 'Activée' : 'Désactivée',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.w800,
                            color: _sharingPosition ? const Color(0xFF10B981) : c.fgSecondary,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Text(
                    'Activez le partage anonyme pour apparaître dans le rayon de 65 m lorsque vous attendez au Resto U.',
                    style: TextStyle(fontSize: 13, color: c.fgSecondary, height: 1.4),
                  ),
                  const SizedBox(height: 14),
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

class _CampusRadarPainter extends CustomPainter {
  final bool isDark;
  final bool satelliteMode;
  final Color crowdColor;
  final List<RadarMarker> markers;
  final int activeCount;
  final double pulseT;
  final String canteenName;
  final bool showUserDot;

  _CampusRadarPainter({
    required this.isDark,
    required this.satelliteMode,
    required this.crowdColor,
    required this.markers,
    required this.activeCount,
    required this.pulseT,
    required this.canteenName,
    required this.showUserDot,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final baseColor = satelliteMode
        ? const Color(0xFF1F2B21)
        : (isDark ? const Color(0xFF14181F) : const Color(0xFFEAE8E1));
    canvas.drawRect(Offset.zero & size, Paint()..color = baseColor);

    // Campus street grid + Resto U blocks
    final roadPaint = Paint()
      ..color = satelliteMode
          ? Colors.white.withValues(alpha: 0.14)
          : (isDark ? const Color(0xFF232934) : Colors.white.withValues(alpha: 0.85))
      ..strokeWidth = 6
      ..style = PaintingStyle.stroke;

    canvas.drawLine(Offset(0, size.height * 0.25), Offset(size.width, size.height * 0.36), roadPaint);
    canvas.drawLine(Offset(size.width * 0.22, 0), Offset(size.width * 0.34, size.height), roadPaint);
    canvas.drawLine(Offset(0, size.height * 0.78), Offset(size.width, size.height * 0.68), roadPaint);

    final buildingPaint = Paint()
      ..color = satelliteMode
          ? const Color(0xFF334137)
          : (isDark ? const Color(0xFF1E242E) : const Color(0xFFDAD6CC));
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        Rect.fromCenter(center: Offset(size.width * 0.5, size.height * 0.48), width: 90, height: 48),
        const Radius.circular(8),
      ),
      buildingPaint,
    );

    final center = Offset(size.width * 0.5, size.height * 0.5);
    final geofenceRadius = math.min(size.width, size.height) * 0.36;

    // Animated Radar Pulse Ring
    final pulseRadius = geofenceRadius * (0.4 + 0.6 * pulseT);
    canvas.drawCircle(
      center,
      pulseRadius,
      Paint()
        ..color = crowdColor.withValues(alpha: (1.0 - pulseT) * 0.25)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2,
    );

    // 65m Geofence Fill + Border
    canvas.drawCircle(
      center,
      geofenceRadius,
      Paint()..color = crowdColor.withValues(alpha: 0.16),
    );
    canvas.drawCircle(
      center,
      geofenceRadius,
      Paint()
        ..color = crowdColor.withValues(alpha: 0.9)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.5,
    );

    // Student markers inside geofence
    final count = markers.isNotEmpty ? markers.length : activeCount.clamp(0, 12);
    for (int i = 0; i < count; i++) {
      final angle = (i * 2.39996) + pulseT * 0.3;
      final distFrac = 0.25 + ((i * 37) % 60) / 100.0;
      final dx = math.cos(angle) * geofenceRadius * distFrac;
      final dy = math.sin(angle) * geofenceRadius * distFrac;
      final pt = center + Offset(dx, dy);
      canvas.drawCircle(pt, 7, Paint()..color = Colors.white);
      canvas.drawCircle(pt, 5, Paint()..color = AppTheme.primary);
    }

    // User location marker
    if (showUserDot) {
      final uPt = center + Offset(-geofenceRadius * 0.42, geofenceRadius * 0.35);
      canvas.drawCircle(uPt, 8.5, Paint()..color = Colors.white);
      canvas.drawCircle(uPt, 6, Paint()..color = const Color(0xFF0EA5E9));
    }

    // Central Resto U pin
    canvas.drawCircle(center, 16, Paint()..color = Colors.white);
    canvas.drawCircle(center, 12, Paint()..color = AppTheme.primary);
    final tp = TextPainter(
      text: const TextSpan(
        text: 'U',
        style: TextStyle(color: Colors.white, fontWeight: FontWeight.w900, fontSize: 12),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    tp.paint(canvas, center - Offset(tp.width / 2, tp.height / 2));
  }

  @override
  bool shouldRepaint(covariant _CampusRadarPainter old) => true;
}
