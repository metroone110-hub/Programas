import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import '../theme/app_theme.dart';

class StudentAvatar extends StatelessWidget {
  final String? photoURL;
  final String displayName;
  final double size;
  final double? borderRadius;
  final bool isCircle;
  final Color? borderColor;
  final double borderWidth;

  const StudentAvatar({
    super.key,
    required this.photoURL,
    required this.displayName,
    this.size = 48,
    this.borderRadius,
    this.isCircle = false,
    this.borderColor,
    this.borderWidth = 0,
  });

  String _initials() {
    final trimmed = displayName.trim();
    if (trimmed.isEmpty) return 'E';
    final parts = trimmed.split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
    if (parts.length >= 2) {
      return '${parts[0][0]}${parts[1][0]}'.toUpperCase();
    }
    return trimmed[0].toUpperCase();
  }

  Uint8List? _decodeDataUri(String raw) {
    if (!raw.startsWith('data:image/')) return null;
    final commaIdx = raw.indexOf(',');
    if (commaIdx < 0 || commaIdx >= raw.length - 1) return null;
    try {
      return base64Decode(raw.substring(commaIdx + 1).trim());
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final clean = (photoURL ?? '').trim();
    final radius = isCircle ? size / 2 : (borderRadius ?? size * 0.32);

    Widget fallback() {
      return Center(
        child: Text(
          _initials(),
          style: TextStyle(
            color: Colors.white,
            fontSize: size * 0.36,
            fontWeight: FontWeight.w800,
          ),
        ),
      );
    }

    Widget child;
    final memBytes = _decodeDataUri(clean);
    if (memBytes != null && memBytes.isNotEmpty) {
      child = Image.memory(
        memBytes,
        width: size,
        height: size,
        fit: BoxFit.cover,
        gaplessPlayback: true,
        errorBuilder: (_, __, ___) => fallback(),
      );
    } else if (clean.startsWith('http://') || clean.startsWith('https://')) {
      child = Image.network(
        clean,
        width: size,
        height: size,
        fit: BoxFit.cover,
        errorBuilder: (_, __, ___) => fallback(),
      );
    } else {
      child = fallback();
    }

    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: AppTheme.primary,
        borderRadius: BorderRadius.circular(radius),
        border: (borderColor != null && borderWidth > 0)
            ? Border.all(color: borderColor!, width: borderWidth)
            : null,
      ),
      clipBehavior: Clip.antiAlias,
      child: child,
    );
  }
}
