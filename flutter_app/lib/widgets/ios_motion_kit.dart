import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../theme/app_theme.dart';

/// Unified Apple-grade motion, sliding-pill & white-sweep shimmer kit
/// matching `src/motion/kit.tsx` and `src/App.tsx` of the Programas PWA.

/// Sweeping white-light skeleton box matching `<Shimmer />` in `src/motion/kit.tsx`.
class IosShimmerBox extends StatefulWidget {
  final double? width;
  final double? height;
  final double borderRadius;
  final Widget? child;

  const IosShimmerBox({
    super.key,
    this.width,
    this.height,
    this.borderRadius = 14,
    this.child,
  });

  @override
  State<IosShimmerBox> createState() => _IosShimmerBoxState();
}

class _IosShimmerBoxState extends State<IosShimmerBox>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1400),
    )..repeat();
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final baseColor = c.isDark
        ? const Color(0xFF222228)
        : const Color(0xFFE6E6EC);
    final highlightColor = c.isDark
        ? Colors.white.withValues(alpha: 0.12)
        : Colors.white.withValues(alpha: 0.72);

    return ClipRRect(
      borderRadius: BorderRadius.circular(widget.borderRadius),
      child: AnimatedBuilder(
        animation: _ctrl,
        builder: (context, child) {
          final t = _ctrl.value;
          final beginX = -1.6 + t * 3.2;
          return Container(
            width: widget.width,
            height: widget.height,
            decoration: BoxDecoration(
              color: baseColor,
              gradient: LinearGradient(
                begin: Alignment(beginX, -0.18),
                end: Alignment(beginX + 1.0, 0.18),
                colors: [
                  baseColor,
                  highlightColor,
                  baseColor,
                ],
                stops: const [0.0, 0.5, 1.0],
              ),
            ),
            child: child,
          );
        },
        child: widget.child,
      ),
    );
  }
}

/// 2-column skeleton grid of dish cards with sweeping white light.
class IosDishSkeletonGrid extends StatelessWidget {
  final int count;

  const IosDishSkeletonGrid({super.key, this.count = 4});

  @override
  Widget build(BuildContext context) {
    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      itemCount: count,
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 2,
        mainAxisSpacing: 12,
        crossAxisSpacing: 12,
        childAspectRatio: 0.56,
      ),
      itemBuilder: (_, __) => const IosCard(
        radius: 24,
        padding: EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                IosShimmerBox(width: 78, height: 12, borderRadius: 6),
                IosShimmerBox(width: 18, height: 18, borderRadius: 9),
              ],
            ),
            SizedBox(height: 10),
            AspectRatio(
              aspectRatio: 1,
              child: IosShimmerBox(borderRadius: 18),
            ),
            SizedBox(height: 12),
            IosShimmerBox(width: 118, height: 15, borderRadius: 7),
            SizedBox(height: 7),
            IosShimmerBox(width: 84, height: 11, borderRadius: 6),
            Spacer(),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                IosShimmerBox(width: 72, height: 16, borderRadius: 7),
                IosShimmerBox(width: 38, height: 38, borderRadius: 11),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Generic card skeleton with sweeping white highlight for tickets / radar / notifications.
class IosCardSkeleton extends StatelessWidget {
  final double height;
  final double borderRadius;

  const IosCardSkeleton({
    super.key,
    this.height = 88,
    this.borderRadius = 24,
  });

  @override
  Widget build(BuildContext context) {
    return IosCard(
      radius: borderRadius,
      padding: const EdgeInsets.all(16),
      child: SizedBox(
        height: height - 32,
        child: const Row(
          children: [
            IosShimmerBox(width: 44, height: 44, borderRadius: 15),
            SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  IosShimmerBox(width: 150, height: 14, borderRadius: 7),
                  SizedBox(height: 8),
                  IosShimmerBox(width: 210, height: 11, borderRadius: 6),
                ],
              ),
            ),
            SizedBox(width: 10),
            IosShimmerBox(width: 64, height: 36, borderRadius: 12),
          ],
        ),
      ),
    );
  }
}

/// Network image with sweeping white shimmer while fetching + smooth fade-in.
class IosNetworkImageWithShimmer extends StatelessWidget {
  final String url;
  final BoxFit fit;
  final Widget Function(BuildContext, Object, StackTrace?) errorBuilder;

  const IosNetworkImageWithShimmer({
    super.key,
    required this.url,
    this.fit = BoxFit.cover,
    required this.errorBuilder,
  });

  @override
  Widget build(BuildContext context) {
    return Image.network(
      url,
      fit: fit,
      errorBuilder: errorBuilder,
      frameBuilder: (context, child, frame, wasSynchronouslyLoaded) {
        if (wasSynchronouslyLoaded) return child;
        return Stack(
          fit: StackFit.expand,
          children: [
            if (frame == null) const IosShimmerBox(borderRadius: 0),
            AnimatedOpacity(
              opacity: frame == null ? 0.0 : 1.0,
              duration: const Duration(milliseconds: 220),
              curve: Curves.easeOutCubic,
              child: child,
            ),
          ],
        );
      },
    );
  }
}

/// Item descriptor for [SlidingSegmentPill].
class SlidingSegmentItem {
  final String label;
  final IconData? icon;
  final int? badge;

  const SlidingSegmentItem({
    required this.label,
    this.icon,
    this.badge,
  });
}

/// Apple segmented pill control where the active background glides horizontally
/// from the previous selection to the new one with a spring settle (`TabPill layoutId`).
class SlidingSegmentPill extends StatelessWidget {
  final List<SlidingSegmentItem> items;
  final int selectedIndex;
  final ValueChanged<int> onChanged;
  final double height;
  final double outerRadius;
  final double pillRadius;
  final double padding;
  final double fontSize;
  final Color? activeColor;
  final Color? activeTextColor;
  final Color? trackColor;
  final bool showBorder;

  const SlidingSegmentPill({
    super.key,
    required this.items,
    required this.selectedIndex,
    required this.onChanged,
    this.height = 44,
    this.outerRadius = 18,
    this.pillRadius = 13,
    this.padding = 5,
    this.fontSize = 14,
    this.activeColor,
    this.activeTextColor,
    this.trackColor,
    this.showBorder = true,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final pillColor = activeColor ?? AppTheme.primary;
    final activeFg = activeTextColor ?? Colors.white;
    final safeIdx = selectedIndex.clamp(0, items.length - 1);

    return Container(
      padding: EdgeInsets.all(padding),
      decoration: BoxDecoration(
        color: trackColor ?? c.surface,
        borderRadius: BorderRadius.circular(outerRadius),
        border: showBorder ? Border.all(color: c.border) : null,
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final count = items.isEmpty ? 1 : items.length;
          final slotW = constraints.maxWidth / count;

          return SizedBox(
            height: height,
            child: Stack(
              children: [
                // Gliding pill highlight
                AnimatedPositioned(
                  duration: const Duration(milliseconds: 300),
                  curve: const Cubic(0.22, 1.20, 0.36, 1.0),
                  left: safeIdx * slotW,
                  top: 0,
                  bottom: 0,
                  width: slotW,
                  child: Container(
                    decoration: BoxDecoration(
                      color: pillColor,
                      borderRadius: BorderRadius.circular(pillRadius),
                      boxShadow: [
                        BoxShadow(
                          color: pillColor.withValues(alpha: 0.28),
                          blurRadius: 10,
                          offset: const Offset(0, 3),
                        ),
                      ],
                    ),
                  ),
                ),

                // Foreground labels
                Row(
                  children: List.generate(items.length, (i) {
                    final item = items[i];
                    final active = i == safeIdx;
                    return Expanded(
                      child: IosBounceTap(
                        pressedScale: 0.94,
                        child: GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: () {
                            if (i != safeIdx) {
                              HapticFeedback.selectionClick();
                              onChanged(i);
                            }
                          },
                          child: SizedBox(
                            height: height,
                            child: Center(
                              child: Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 6),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    if (item.icon != null) ...[
                                      Icon(
                                        item.icon,
                                        size: 16,
                                        color: active ? activeFg : c.fgSecondary,
                                      ),
                                      const SizedBox(width: 5),
                                    ],
                                    Flexible(
                                      child: AnimatedDefaultTextStyle(
                                        duration: const Duration(milliseconds: 180),
                                        style: TextStyle(
                                          fontSize: fontSize,
                                          fontWeight: FontWeight.w700,
                                          color: active ? activeFg : c.fgSecondary,
                                          letterSpacing: -0.1,
                                        ),
                                        child: Text(
                                          item.label,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    );
                  }),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

/// Quick vertical crossfade + subtle rise matching `<SwapPresence />` in `src/motion/kit.tsx`.
class IosSwapPresence extends StatelessWidget {
  final Object contentKey;
  final Widget child;

  const IosSwapPresence({
    super.key,
    required this.contentKey,
    required this.child,
  });

  @override
  Widget build(BuildContext context) {
    return AnimatedSwitcher(
      duration: const Duration(milliseconds: 210),
      switchInCurve: const Cubic(0.32, 0.72, 0.0, 1.0),
      switchOutCurve: Curves.easeOut,
      transitionBuilder: (child, anim) {
        final slide = Tween<Offset>(
          begin: const Offset(0, 0.025),
          end: Offset.zero,
        ).animate(anim);
        return FadeTransition(
          opacity: anim,
          child: SlideTransition(position: slide, child: child),
        );
      },
      child: KeyedSubtree(
        key: ValueKey<Object>(contentKey),
        child: child,
      ),
    );
  }
}

/// Concentric pulsing dot matching `<LiveSignal />` in `src/motion/kit.tsx`.
class IosLiveSignalDot extends StatefulWidget {
  final Color color;
  final double size;
  final bool active;

  const IosLiveSignalDot({
    super.key,
    required this.color,
    this.size = 8,
    this.active = true,
  });

  @override
  State<IosLiveSignalDot> createState() => _IosLiveSignalDotState();
}

class _IosLiveSignalDotState extends State<IosLiveSignalDot>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1600),
    );
    if (widget.active) _ctrl.repeat();
  }

  @override
  void didUpdateWidget(covariant IosLiveSignalDot oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.active && !_ctrl.isAnimating) {
      _ctrl.repeat();
    } else if (!widget.active && _ctrl.isAnimating) {
      _ctrl.stop();
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: widget.size * 2.2,
      height: widget.size * 2.2,
      child: Stack(
        alignment: Alignment.center,
        children: [
          if (widget.active)
            AnimatedBuilder(
              animation: _ctrl,
              builder: (_, __) {
                final t = Curves.easeOut.transform(_ctrl.value);
                final scale = 1.0 + t * 1.45;
                final opacity = (1.0 - t) * 0.65;
                return Transform.scale(
                  scale: scale,
                  child: Container(
                    width: widget.size,
                    height: widget.size,
                    decoration: BoxDecoration(
                      color: widget.color.withValues(alpha: opacity),
                      shape: BoxShape.circle,
                    ),
                  ),
                );
              },
            ),
          Container(
            width: widget.size,
            height: widget.size,
            decoration: BoxDecoration(
              color: widget.color,
              shape: BoxShape.circle,
            ),
          ),
        ],
      ),
    );
  }
}

/// Offline mode pill banner matching the PWA (`Mode hors-ligne · Vos tickets QR restent utilisables`).
class OfflineModeBanner extends StatelessWidget {
  final bool isOffline;
  final bool isRetrying;
  final VoidCallback onRetry;

  const OfflineModeBanner({
    super.key,
    required this.isOffline,
    required this.isRetrying,
    required this.onRetry,
  });

  @override
  Widget build(BuildContext context) {
    return AnimatedSize(
      duration: const Duration(milliseconds: 240),
      curve: const Cubic(0.32, 0.72, 0.0, 1.0),
      child: isOffline
          ? Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 2),
              child: IosBounceTap(
                pressedScale: 0.96,
                child: GestureDetector(
                  onTap: isRetrying ? null : () {
                    HapticFeedback.lightImpact();
                    onRetry();
                  },
                  child: Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                    decoration: BoxDecoration(
                      color: const Color(0xFFF59E0B),
                      borderRadius: BorderRadius.circular(18),
                      boxShadow: [
                        BoxShadow(
                          color: const Color(0xFFF59E0B).withValues(alpha: 0.28),
                          blurRadius: 14,
                          offset: const Offset(0, 4),
                        ),
                      ],
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.wifi_off_rounded,
                          size: 17,
                          color: Color(0xFF1D1D1F),
                        ),
                        const SizedBox(width: 9),
                        const Expanded(
                          child: Text(
                            'Mode hors-ligne · Vos tickets QR restent utilisables',
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w800,
                              color: Color(0xFF1D1D1F),
                              height: 1.25,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(
                            color: const Color(0x22000000),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: isRetrying
                              ? const SizedBox(
                                  width: 12,
                                  height: 12,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 1.8,
                                    color: Color(0xFF1D1D1F),
                                  ),
                                )
                              : const Icon(
                                  Icons.refresh_rounded,
                                  size: 14,
                                  color: Color(0xFF1D1D1F),
                                ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            )
          : const SizedBox.shrink(),
    );
  }
}

/// Thin top orange scroll progress bar matching `<ScrollProgressBar />` in `src/motion/kit.tsx`.
class IosScrollProgressBar extends StatelessWidget {
  final double progress; // 0.0 to 1.0

  const IosScrollProgressBar({super.key, required this.progress});

  @override
  Widget build(BuildContext context) {
    final p = progress.clamp(0.0, 1.0);
    return AnimatedOpacity(
      opacity: p > 0.01 ? 1.0 : 0.0,
      duration: const Duration(milliseconds: 160),
      child: SizedBox(
        height: 2.5,
        width: double.infinity,
        child: Align(
          alignment: Alignment.centerLeft,
          child: FractionallySizedBox(
            widthFactor: p,
            child: Container(
              height: 2.5,
              decoration: const BoxDecoration(
                gradient: LinearGradient(
                  colors: [
                    Color(0xFFEA580C),
                    Color(0xFFF59E0B),
                    Color(0xFFEA580C),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
