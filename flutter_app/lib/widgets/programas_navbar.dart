import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../models/models.dart';
import '../theme/app_theme.dart';

/// Exact frosted top navigation bar matching `Navbar.tsx`
class ProgramasNavbar extends StatelessWidget {
  final List<Canteen> canteens;
  final Canteen selectedCanteen;
  final ValueChanged<Canteen> onSelectCanteen;
  final int cartCount;
  final VoidCallback onOpenCart;
  final int unreadNotificationsCount;
  final VoidCallback? onOpenNotifications;
  final VoidCallback onOpenSupport;
  final VoidCallback? onOpenAdmin;
  final VoidCallback? onLockApp;
  final bool isDark;
  final VoidCallback onToggleTheme;

  const ProgramasNavbar({
    super.key,
    required this.canteens,
    required this.selectedCanteen,
    required this.onSelectCanteen,
    required this.cartCount,
    required this.onOpenCart,
    this.unreadNotificationsCount = 0,
    this.onOpenNotifications,
    required this.onOpenSupport,
    this.onOpenAdmin,
    this.onLockApp,
    required this.isDark,
    required this.onToggleTheme,
  });

  void _openCanteenPicker(BuildContext context) {
    final c = context.pColors;
    HapticFeedback.lightImpact();
    showModalBottomSheet(
      context: context,
      backgroundColor: c.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 40,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: 12),
                  decoration: BoxDecoration(
                    color: c.fgTertiary.withValues(alpha: 0.35),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
                child: Text(
                  'CHOISIR UN RESTAURANT',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 1.0,
                    color: c.fgSecondary,
                  ),
                ),
              ),
              const SizedBox(height: 6),
              for (final canteen in canteens)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: IosBounceTap(
                    pressedScale: 0.96,
                    child: Material(
                    color: canteen.id == selectedCanteen.id
                        ? AppTheme.primary.withValues(alpha: 0.12)
                        : c.bg,
                    borderRadius: BorderRadius.circular(16),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(16),
                      onTap: () {
                        HapticFeedback.selectionClick();
                        onSelectCanteen(canteen);
                        Navigator.pop(ctx);
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                        child: Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    canteen.name,
                                    style: TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w700,
                                      color: canteen.id == selectedCanteen.id
                                          ? AppTheme.primary
                                          : c.fg,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    '${canteen.city} • ${canteen.openingHoursDejeuner}',
                                    style: TextStyle(fontSize: 11.5, color: c.fgSecondary),
                                  ),
                                ],
                              ),
                            ),
                            if (canteen.id == selectedCanteen.id)
                              const Icon(Icons.check_circle_rounded, color: AppTheme.primary, size: 20),
                          ],
                        ),
                      ),
                    ),
                  ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final topPad = MediaQuery.of(context).padding.top;

    return ClipRect(
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 18, sigmaY: 18),
        child: Container(
          padding: EdgeInsets.fromLTRB(16, topPad + 8, 16, 10),
          decoration: BoxDecoration(
            color: (c.isDark ? const Color(0xCC0C0C0E) : const Color(0xDDF5F5F7)),
            border: Border(bottom: BorderSide(color: c.border, width: 1)),
          ),
          child: Row(
            children: [
              // Brand + Canteen Selector
              Expanded(
                child: Row(
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(11),
                      child: Image.asset(
                        'assets/images/programas_logo.png',
                        width: 38,
                        height: 38,
                        fit: BoxFit.cover,
                        errorBuilder: (_, __, ___) => Container(
                          width: 38,
                          height: 38,
                          decoration: BoxDecoration(
                            color: AppTheme.primary,
                            borderRadius: BorderRadius.circular(11),
                          ),
                          child: const Icon(Icons.restaurant_rounded, color: Colors.white, size: 20),
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            'Programas',
                            style: TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.4,
                              color: c.fg,
                              height: 1.05,
                            ),
                          ),
                          const SizedBox(height: 1),
                          IosBounceTap(
                            pressedScale: 0.95,
                            child: GestureDetector(
                              onTap: () => _openCanteenPicker(context),
                              child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Flexible(
                                  child: Text(
                                    selectedCanteen.name,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                      color: c.fgSecondary,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 2),
                                Icon(
                                  Icons.keyboard_arrow_down_rounded,
                                  size: 16,
                                  color: c.fgSecondary,
                                ),
                              ],
                            ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

              const SizedBox(width: 8),

              // Action circular 38x38 buttons
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  _NavCircleBtn(
                    icon: isDark ? Icons.wb_sunny_rounded : Icons.nightlight_round,
                    iconColor: isDark ? const Color(0xFFF59E0B) : c.fg,
                    tooltip: isDark ? 'Mode clair' : 'Mode sombre',
                    onTap: () {
                      HapticFeedback.lightImpact();
                      onToggleTheme();
                    },
                  ),
                  if (onOpenNotifications != null) ...[
                    const SizedBox(width: 7),
                    Stack(
                      clipBehavior: Clip.none,
                      children: [
                        _NavCircleBtn(
                          icon: Icons.notifications_none_rounded,
                          iconColor: c.fg,
                          tooltip: 'Notifications',
                          onTap: () {
                            HapticFeedback.lightImpact();
                            onOpenNotifications!();
                          },
                        ),
                        if (unreadNotificationsCount > 0)
                          Positioned(
                            top: -3,
                            right: -3,
                            child: Container(
                              constraints: const BoxConstraints(minWidth: 17, minHeight: 17),
                              padding: const EdgeInsets.symmetric(horizontal: 4),
                              decoration: BoxDecoration(
                                color: AppTheme.danger,
                                borderRadius: BorderRadius.circular(9),
                                border: Border.all(color: c.surface, width: 1.5),
                              ),
                              alignment: Alignment.center,
                              child: Text(
                                unreadNotificationsCount > 99 ? '99+' : '$unreadNotificationsCount',
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 9.5,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ],
                  if (onOpenAdmin != null) ...[
                    const SizedBox(width: 7),
                    _NavCircleBtn(
                      icon: Icons.admin_panel_settings_outlined,
                      iconColor: c.fg,
                      tooltip: 'Administration',
                      onTap: onOpenAdmin!,
                    ),
                  ],
                  if (cartCount > 0) ...[
                    const SizedBox(width: 7),
                    IosBounceTap(
                      pressedScale: 0.88,
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          Material(
                          color: AppTheme.primary,
                          shape: const CircleBorder(),
                          child: InkWell(
                            customBorder: const CircleBorder(),
                            onTap: () {
                              HapticFeedback.lightImpact();
                              onOpenCart();
                            },
                            child: const SizedBox(
                              width: 38,
                              height: 38,
                              child: Icon(Icons.shopping_bag_outlined, color: Colors.white, size: 18),
                            ),
                          ),
                        ),
                        Positioned(
                          top: -4,
                          right: -4,
                          child: Container(
                            constraints: const BoxConstraints(minWidth: 18, minHeight: 18),
                            padding: const EdgeInsets.symmetric(horizontal: 4),
                            decoration: BoxDecoration(
                              color: Colors.white,
                              borderRadius: BorderRadius.circular(9),
                              border: Border.all(color: AppTheme.primary, width: 1.5),
                            ),
                            alignment: Alignment.center,
                            child: Text(
                              '$cartCount',
                              style: const TextStyle(
                                color: AppTheme.primary,
                                fontSize: 10,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    ),
                  ],
                  const SizedBox(width: 7),
                  _NavCircleBtn(
                    icon: Icons.headset_mic_outlined,
                    iconColor: AppTheme.primary,
                    tooltip: 'Assistance CROU',
                    onTap: () {
                      HapticFeedback.lightImpact();
                      onOpenSupport();
                    },
                  ),
                  if (onLockApp != null) ...[
                    const SizedBox(width: 7),
                    _NavCircleBtn(
                      icon: Icons.lock_outline_rounded,
                      iconColor: c.fg,
                      tooltip: 'Verrouiller l\'app',
                      onTap: () {
                        HapticFeedback.lightImpact();
                        onLockApp!();
                      },
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _NavCircleBtn extends StatelessWidget {
  final IconData icon;
  final Color iconColor;
  final String tooltip;
  final VoidCallback onTap;

  const _NavCircleBtn({
    required this.icon,
    required this.iconColor,
    required this.tooltip,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Tooltip(
      message: tooltip,
      child: IosBounceTap(
        pressedScale: 0.88,
        child: Material(
        color: c.surface,
        shape: CircleBorder(side: BorderSide(color: c.border, width: 1)),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(
            width: 38,
            height: 38,
            child: Icon(icon, color: iconColor, size: 18),
          ),
        ),
        ),
      ),
    );
  }
}
