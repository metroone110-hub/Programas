import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../theme/app_theme.dart';

/// Exact 5-tab iOS-styled bottom navigation matching `MobileBottomNav.tsx`
/// with a horizontally gliding orange pill (`TabPill layoutId`) and spring tap bounce.
/// Order: Accueil, Menu, Radar (badge), Tickets (badge), Profil
class ProgramasBottomNav extends StatelessWidget {
  final int activeIndex;
  final ValueChanged<int> onSelect;
  final int validTicketsCount;
  final int radarActiveCount;

  const ProgramasBottomNav({
    super.key,
    required this.activeIndex,
    required this.onSelect,
    required this.validTicketsCount,
    required this.radarActiveCount,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final bottomPad = MediaQuery.of(context).padding.bottom;

    final tabs = [
      (icon: Icons.home_rounded, label: 'Accueil', badge: 0),
      (icon: Icons.restaurant_menu_rounded, label: 'Menu', badge: 0),
      (icon: Icons.radar_rounded, label: 'Radar', badge: radarActiveCount),
      (icon: Icons.confirmation_number_rounded, label: 'Tickets', badge: validTicketsCount),
      (icon: Icons.person_rounded, label: 'Profil', badge: 0),
    ];

    final safeIdx = activeIndex.clamp(0, tabs.length - 1);

    return ClipRect(
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
        child: Container(
          padding: EdgeInsets.fromLTRB(6, 6, 6, bottomPad > 0 ? bottomPad + 4 : 8),
          decoration: BoxDecoration(
            color: (c.isDark ? const Color(0xDC0C0C0E) : const Color(0xE8FFFFFF)),
            border: Border(top: BorderSide(color: c.border, width: 1)),
          ),
          child: LayoutBuilder(
            builder: (context, constraints) {
              final tabWidth = constraints.maxWidth / tabs.length;
              return Stack(
                children: [
                  // Horizontally gliding orange indicator pill
                  AnimatedPositioned(
                    duration: const Duration(milliseconds: 300),
                    curve: const Cubic(0.22, 1.20, 0.36, 1.0),
                    left: safeIdx * tabWidth + 2,
                    width: tabWidth - 4,
                    top: 0,
                    bottom: 0,
                    child: Container(
                      decoration: BoxDecoration(
                        color: AppTheme.primary,
                        borderRadius: BorderRadius.circular(16),
                        boxShadow: [
                          BoxShadow(
                            color: AppTheme.primary.withValues(alpha: 0.34),
                            blurRadius: 16,
                            offset: const Offset(0, 6),
                          ),
                        ],
                      ),
                    ),
                  ),

                  // Foreground interactive tab slots
                  Row(
                    children: List.generate(tabs.length, (i) {
                      final tab = tabs[i];
                      final isActive = i == safeIdx;
                      return Expanded(
                        child: IosBounceTap(
                          pressedScale: 0.90,
                          child: GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onTap: () {
                              HapticFeedback.lightImpact();
                              onSelect(i);
                            },
                            child: Container(
                              margin: const EdgeInsets.symmetric(horizontal: 2),
                              padding: const EdgeInsets.symmetric(vertical: 7, horizontal: 2),
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  AnimatedScale(
                                    scale: isActive ? 1.08 : 1.0,
                                    duration: const Duration(milliseconds: 240),
                                    curve: Curves.easeOutBack,
                                    child: Stack(
                                      clipBehavior: Clip.none,
                                      children: [
                                        Icon(
                                          tab.icon,
                                          size: 21,
                                          color: isActive ? Colors.white : c.fgSecondary,
                                        ),
                                        if (tab.badge > 0)
                                          Positioned(
                                            top: -5,
                                            right: -10,
                                            child: Container(
                                              constraints: const BoxConstraints(minWidth: 16, minHeight: 16),
                                              padding: const EdgeInsets.symmetric(horizontal: 4),
                                              decoration: BoxDecoration(
                                                color: isActive ? Colors.white : AppTheme.primary,
                                                borderRadius: BorderRadius.circular(8),
                                                border: Border.all(
                                                  color: isActive ? AppTheme.primary : c.surface,
                                                  width: 1.5,
                                                ),
                                              ),
                                              alignment: Alignment.center,
                                              child: Text(
                                                tab.badge > 99 ? '99' : '${tab.badge}',
                                                style: TextStyle(
                                                  fontSize: 9,
                                                  fontWeight: FontWeight.w800,
                                                  color: isActive ? AppTheme.primary : Colors.white,
                                                ),
                                              ),
                                            ),
                                          ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(height: 3),
                                  AnimatedDefaultTextStyle(
                                    duration: const Duration(milliseconds: 180),
                                    style: TextStyle(
                                      fontSize: 10.5,
                                      fontWeight: isActive ? FontWeight.w800 : FontWeight.w600,
                                      color: isActive ? Colors.white : c.fgSecondary,
                                      letterSpacing: -0.1,
                                    ),
                                    child: Text(
                                      tab.label,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    }),
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}
