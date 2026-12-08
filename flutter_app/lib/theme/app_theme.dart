import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:shared_preferences/shared_preferences.dart';

class ThemeController extends ChangeNotifier {
  static const String _prefKey = 'programas_theme_v1';
  ThemeMode _mode = ThemeMode.light;

  ThemeController() {
    _load();
  }

  ThemeMode get mode => _mode;
  bool get isDark => _mode == ThemeMode.dark;

  Future<void> _load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final val = prefs.getString(_prefKey);
      if (val == 'dark') {
        _mode = ThemeMode.dark;
        notifyListeners();
      } else if (val == 'light') {
        _mode = ThemeMode.light;
        notifyListeners();
      }
    } catch (_) {}
  }

  Future<void> setTheme(ThemeMode next) async {
    if (_mode == next) return;
    _mode = next;
    notifyListeners();
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_prefKey, next == ThemeMode.dark ? 'dark' : 'light');
    } catch (_) {}
  }

  Future<void> toggle() => setTheme(isDark ? ThemeMode.light : ThemeMode.dark);
}

@immutable
class ProgramasColors extends ThemeExtension<ProgramasColors> {
  final Color bg;
  final Color surface;
  final Color surface2;
  final Color elevated;
  final Color grouped;
  final Color fg;
  final Color fgSecondary;
  final Color fgTertiary;
  final Color border;
  final Color accent;
  final bool isDark;

  const ProgramasColors({
    required this.bg,
    required this.surface,
    required this.surface2,
    required this.elevated,
    required this.grouped,
    required this.fg,
    required this.fgSecondary,
    required this.fgTertiary,
    required this.border,
    required this.accent,
    required this.isDark,
  });

  static const light = ProgramasColors(
    bg: Color(0xFFF5F5F7),
    surface: Color(0xFFFFFFFF),
    surface2: Color(0xFFFAFAFA),
    elevated: Color(0xFFFFFFFF),
    grouped: Color(0xFFEBEBEF),
    fg: Color(0xFF1D1D1F),
    fgSecondary: Color(0xFF52525B),
    fgTertiary: Color(0xFF71717A),
    border: Color(0x141D1D1F),
    accent: Color(0xFFEA580C),
    isDark: false,
  );

  static const dark = ProgramasColors(
    bg: Color(0xFF0C0C0E),
    surface: Color(0xFF161619),
    surface2: Color(0xFF1E1E22),
    elevated: Color(0xFF242429),
    grouped: Color(0xFF202026),
    fg: Color(0xFFF5F5F7),
    fgSecondary: Color(0xBDF5F5F7),
    fgTertiary: Color(0x7AF5F5F7),
    border: Color(0x1AFFFFFF),
    accent: Color(0xFFEA580C),
    isDark: true,
  );

  @override
  ProgramasColors copyWith({
    Color? bg,
    Color? surface,
    Color? surface2,
    Color? elevated,
    Color? grouped,
    Color? fg,
    Color? fgSecondary,
    Color? fgTertiary,
    Color? border,
    Color? accent,
    bool? isDark,
  }) {
    return ProgramasColors(
      bg: bg ?? this.bg,
      surface: surface ?? this.surface,
      surface2: surface2 ?? this.surface2,
      elevated: elevated ?? this.elevated,
      grouped: grouped ?? this.grouped,
      fg: fg ?? this.fg,
      fgSecondary: fgSecondary ?? this.fgSecondary,
      fgTertiary: fgTertiary ?? this.fgTertiary,
      border: border ?? this.border,
      accent: accent ?? this.accent,
      isDark: isDark ?? this.isDark,
    );
  }

  @override
  ProgramasColors lerp(ThemeExtension<ProgramasColors>? other, double t) {
    if (other is! ProgramasColors) return this;
    return ProgramasColors(
      bg: Color.lerp(bg, other.bg, t)!,
      surface: Color.lerp(surface, other.surface, t)!,
      surface2: Color.lerp(surface2, other.surface2, t)!,
      elevated: Color.lerp(elevated, other.elevated, t)!,
      grouped: Color.lerp(grouped, other.grouped, t)!,
      fg: Color.lerp(fg, other.fg, t)!,
      fgSecondary: Color.lerp(fgSecondary, other.fgSecondary, t)!,
      fgTertiary: Color.lerp(fgTertiary, other.fgTertiary, t)!,
      border: Color.lerp(border, other.border, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      isDark: t < 0.5 ? isDark : other.isDark,
    );
  }
}

extension ProgramasThemeExt on BuildContext {
  ProgramasColors get pColors =>
      Theme.of(this).extension<ProgramasColors>() ?? ProgramasColors.light;
}

class AppTheme {
  static const Color primary = Color(0xFFEA580C);
  static const Color primaryDark = Color(0xFFC2410C);
  static const Color secondaryGreen = Color(0xFF15803D);
  static const Color darkBackground = Color(0xFF0C0C0E);
  static const Color darkSurface = Color(0xFF161619);
  static const Color lightBackground = Color(0xFFF5F5F7);
  static const Color lightSurface = Color(0xFFFFFFFF);
  static const Color borderLight = Color(0x141D1D1F);
  static const Color borderDark = Color(0x1AFFFFFF);

  static const Color textPrimaryLight = Color(0xFF1D1D1F);
  static const Color textSecondaryLight = Color(0xFF52525B);
  static const Color textPrimaryDark = Color(0xFFF5F5F7);
  static const Color textSecondaryDark = Color(0xBDF5F5F7);

  static const Color ivoryPaper = Color(0xFFFCFAF3);
  static const Color ivoryStub = Color(0xFFF7F3E6);
  static const Color ivoryBorder = Color(0xFFE3DCC7);
  static const Color ivoryInk = Color(0xFF18181B);
  static const Color ivoryMuted = Color(0xFF57534E);
  static const Color ivoryCaption = Color(0xFF78716C);

  static const Color success = Color(0xFF10B981);
  static const Color danger = Color(0xFFEF4444);
  static const Color warning = Color(0xFFF59E0B);

  static ThemeData get lightTheme => _buildTheme(ProgramasColors.light, Brightness.light);
  static ThemeData get darkTheme => _buildTheme(ProgramasColors.dark, Brightness.dark);

  static ThemeData _buildTheme(ProgramasColors c, Brightness brightness) {
    final baseText = GoogleFonts.plusJakartaSansTextTheme();
    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      primaryColor: c.accent,
      scaffoldBackgroundColor: c.bg,
      pageTransitionsTheme: const PageTransitionsTheme(
        builders: {
          TargetPlatform.android: CupertinoPageTransitionsBuilder(),
          TargetPlatform.iOS: CupertinoPageTransitionsBuilder(),
        },
      ),
      extensions: [c],
      colorScheme: ColorScheme(
        brightness: brightness,
        primary: c.accent,
        onPrimary: Colors.white,
        secondary: primaryDark,
        onSecondary: Colors.white,
        surface: c.surface,
        onSurface: c.fg,
        error: danger,
        onError: Colors.white,
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: c.surface,
        foregroundColor: c.fg,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        titleTextStyle: GoogleFonts.plusJakartaSans(
          fontSize: 17,
          fontWeight: FontWeight.w800,
          color: c.fg,
          letterSpacing: -0.3,
        ),
      ),
      cardTheme: CardThemeData(
        color: c.surface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(26),
          side: BorderSide(color: c.border, width: 1),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: c.bg,
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(18),
          borderSide: BorderSide(color: c.border),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(18),
          borderSide: BorderSide(color: c.border, width: 1),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(18),
          borderSide: BorderSide(color: c.accent, width: 1.5),
        ),
        labelStyle: GoogleFonts.plusJakartaSans(
          fontSize: 13,
          color: c.fgSecondary,
          fontWeight: FontWeight.w600,
        ),
        hintStyle: GoogleFonts.plusJakartaSans(
          fontSize: 14,
          color: c.fgTertiary,
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: c.accent,
          foregroundColor: Colors.white,
          elevation: 0,
          minimumSize: const Size(0, 52),
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
          textStyle: GoogleFonts.plusJakartaSans(
            fontSize: 16,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.2,
          ),
        ),
      ),
      textTheme: baseText.apply(bodyColor: c.fg, displayColor: c.fg).copyWith(
            displayLarge: GoogleFonts.plusJakartaSans(
              fontSize: 34,
              fontWeight: FontWeight.w800,
              color: c.fg,
              letterSpacing: -0.6,
              height: 1.06,
            ),
            headlineMedium: GoogleFonts.plusJakartaSans(
              fontSize: 24,
              fontWeight: FontWeight.w800,
              color: c.fg,
              letterSpacing: -0.4,
            ),
            titleMedium: GoogleFonts.plusJakartaSans(
              fontSize: 17.5,
              fontWeight: FontWeight.w700,
              color: c.fg,
              letterSpacing: -0.25,
            ),
            bodyLarge: GoogleFonts.plusJakartaSans(
              fontSize: 16.5,
              fontWeight: FontWeight.w600,
              color: c.fg,
              letterSpacing: -0.15,
              height: 1.45,
            ),
            bodyMedium: GoogleFonts.plusJakartaSans(
              fontSize: 15.5,
              fontWeight: FontWeight.w500,
              color: c.fg,
              letterSpacing: -0.1,
              height: 1.45,
            ),
            bodySmall: GoogleFonts.plusJakartaSans(
              fontSize: 13.5,
              fontWeight: FontWeight.w600,
              color: c.fgSecondary,
              letterSpacing: -0.1,
            ),
          ),
    );
  }
}

/// Formats numbers with French space grouping (e.g., 60 000)
String formatFrenchInt(num value) {
  final s = value.round().toString();
  final buf = StringBuffer();
  for (int i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 == 0 && s[i - 1] != '-') {
      buf.write(' ');
    }
    buf.write(s[i]);
  }
  return buf.toString();
}

/// Exact `.ios-card` container replica
class IosCard extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry? padding;
  final Color? color;
  final Color? borderColor;
  final double radius;
  final List<BoxShadow>? shadows;

  const IosCard({
    super.key,
    required this.child,
    this.padding,
    this.color,
    this.borderColor,
    this.radius = 26,
    this.shadows,
  });

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Container(
      padding: padding,
      decoration: BoxDecoration(
        color: color ?? c.surface,
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(color: borderColor ?? c.border, width: 1),
        boxShadow: shadows ??
            [
              BoxShadow(
                color: Colors.black.withValues(alpha: c.isDark ? 0.36 : 0.05),
                blurRadius: c.isDark ? 24 : 20,
                offset: const Offset(0, 6),
              ),
            ],
      ),
      child: child,
    );
  }
}

/// Top diagonal hatched guilloche bar (`6px` or `10px`)
class GuillocheStrip extends StatelessWidget {
  final Color baseColor;
  final double height;

  const GuillocheStrip({
    super.key,
    required this.baseColor,
    this.height = 8,
  });

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: height,
      width: double.infinity,
      child: CustomPaint(
        painter: _GuillochePainter(baseColor: baseColor),
      ),
    );
  }
}

class _GuillochePainter extends CustomPainter {
  final Color baseColor;

  _GuillochePainter({required this.baseColor});

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = baseColor);
    final stripePaint = Paint()
      ..color = Colors.white.withValues(alpha: 0.18)
      ..strokeWidth = 2.5
      ..style = PaintingStyle.stroke;

    for (double x = -size.height; x < size.width + size.height; x += 7) {
      canvas.drawLine(
        Offset(x, size.height),
        Offset(x + size.height, 0),
        stripePaint,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _GuillochePainter old) => old.baseColor != baseColor;
}

/// Circular side notches + dashed horizontal tear line matching `.ticket-notch-left` / `.ticket-notch-right`
class PerforatedNotchDivider extends StatelessWidget {
  final Color notchColor;
  final Color dashColor;
  final Color? upperHalfBg;
  final Color? lowerHalfBg;
  final double notchRadius;
  final double height;

  const PerforatedNotchDivider({
    super.key,
    required this.notchColor,
    this.dashColor = const Color(0x30000000),
    this.upperHalfBg,
    this.lowerHalfBg,
    this.notchRadius = 11,
    this.height = 24,
  });

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: height,
      width: double.infinity,
      child: CustomPaint(
        painter: _NotchDividerPainter(
          notchColor: notchColor,
          dashColor: dashColor,
          upperHalfBg: upperHalfBg,
          lowerHalfBg: lowerHalfBg,
          notchRadius: notchRadius,
        ),
      ),
    );
  }
}

class _NotchDividerPainter extends CustomPainter {
  final Color notchColor;
  final Color dashColor;
  final Color? upperHalfBg;
  final Color? lowerHalfBg;
  final double notchRadius;

  _NotchDividerPainter({
    required this.notchColor,
    required this.dashColor,
    this.upperHalfBg,
    this.lowerHalfBg,
    required this.notchRadius,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final cy = size.height / 2;
    if (upperHalfBg != null) {
      canvas.drawRect(
        Rect.fromLTWH(0, 0, size.width, cy),
        Paint()..color = upperHalfBg!,
      );
    }
    if (lowerHalfBg != null) {
      canvas.drawRect(
        Rect.fromLTWH(0, cy, size.width, size.height - cy),
        Paint()..color = lowerHalfBg!,
      );
    }

    // Dashed line
    final dashPaint = Paint()
      ..color = dashColor
      ..strokeWidth = 1.6;
    const dashW = 5.0;
    const gapW = 4.5;
    double startX = notchRadius + 8;
    final endX = size.width - notchRadius - 8;
    while (startX < endX) {
      final segEnd = (startX + dashW).clamp(0.0, endX);
      canvas.drawLine(Offset(startX, cy), Offset(segEnd, cy), dashPaint);
      startX += dashW + gapW;
    }

    // Left & right half-circle notches
    final notchPaint = Paint()..color = notchColor;
    canvas.drawCircle(Offset(0, cy), notchRadius, notchPaint);
    canvas.drawCircle(Offset(size.width, cy), notchRadius, notchPaint);
  }

  @override
  bool shouldRepaint(covariant _NotchDividerPainter old) =>
      old.notchColor != notchColor ||
      old.dashColor != dashColor ||
      old.upperHalfBg != upperHalfBg ||
      old.lowerHalfBg != lowerHalfBg;
}


/// Global iOS-style elastic bounce scroll physics + thin Cupertino scrollbar on all platforms.
class IosBouncingScrollBehavior extends MaterialScrollBehavior {
  const IosBouncingScrollBehavior();

  @override
  ScrollPhysics getScrollPhysics(BuildContext context) {
    return const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics());
  }
}

/// Apple spring tap scale (fast inward press -> elastic overshoot rebound) inspired by iOS controls.
/// Uses Listener so it never competes with child GestureDetectors or InkWells.
class IosBounceTap extends StatefulWidget {
  final Widget child;
  final double pressedScale;
  final bool enabled;

  const IosBounceTap({
    super.key,
    required this.child,
    this.pressedScale = 0.945,
    this.enabled = true,
  });

  @override
  State<IosBounceTap> createState() => _IosBounceTapState();
}

class _IosBounceTapState extends State<IosBounceTap>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;
  late Animation<double> _scaleAnim;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 260),
      reverseDuration: const Duration(milliseconds: 85),
      value: 1.0,
    );
    _scaleAnim = const AlwaysStoppedAnimation<double>(1.0);
  }

  void _pressIn() {
    if (!widget.enabled) return;
    _scaleAnim = Tween<double>(
      begin: _scaleAnim.value,
      end: widget.pressedScale,
    ).animate(
      CurvedAnimation(parent: _ctrl, curve: Curves.easeOutCubic),
    );
    _ctrl
      ..duration = const Duration(milliseconds: 85)
      ..forward(from: 0);
  }

  void _releaseOut() {
    if (!widget.enabled) return;
    _scaleAnim = Tween<double>(
      begin: _scaleAnim.value,
      end: 1.0,
    ).animate(
      CurvedAnimation(parent: _ctrl, curve: Curves.easeOutBack),
    );
    _ctrl
      ..duration = const Duration(milliseconds: 260)
      ..forward(from: 0);
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.enabled) return widget.child;
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: (_) => _pressIn(),
      onPointerUp: (_) => _releaseOut(),
      onPointerCancel: (_) => _releaseOut(),
      child: AnimatedBuilder(
        animation: _ctrl,
        builder: (_, child) => Transform.scale(
          scale: _scaleAnim.value,
          alignment: Alignment.center,
          child: child,
        ),
        child: widget.child,
      ),
    );
  }
}
