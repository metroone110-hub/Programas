import 'dart:async';
import 'dart:math' as math;
import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../services/auth_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';
import 'student_avatar.dart';

/// Ivory security-paper ticket row matching `TicketsView.tsx`
class IvoryVoucherCard extends StatelessWidget {
  final MealTicket ticket;
  final Color canvasBg;
  final VoidCallback onOpen;
  final VoidCallback? onTransfer;

  const IvoryVoucherCard({
    super.key,
    required this.ticket,
    required this.canvasBg,
    required this.onOpen,
    this.onTransfer,
  });

  @override
  Widget build(BuildContext context) {
    final isValid = ticket.isValid;
    final stripColor = !isValid
        ? const Color(0xFFB91C1C)
        : ticket.mealType == 'diner'
            ? const Color(0xFF18181B)
            : const Color(0xFFC2410C);

    return GestureDetector(
      onTap: () {
        HapticFeedback.lightImpact();
        onOpen();
      },
      child: Container(
        decoration: BoxDecoration(
          color: AppTheme.ivoryPaper,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(
            color: isValid ? AppTheme.ivoryBorder : const Color(0xB3B91C1C),
            width: isValid ? 1 : 2,
          ),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.08),
              blurRadius: 24,
              offset: const Offset(0, 8),
            ),
          ],
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            GuillocheStrip(baseColor: stripColor, height: 6),

            if (ticket.transferredFrom != null && ticket.transferredFrom!.isNotEmpty)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
                decoration: const BoxDecoration(
                  color: AppTheme.ivoryStub,
                  border: Border(bottom: BorderSide(color: Color(0xFFE8E1CD))),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Row(
                        children: [
                          CircleAvatar(
                            radius: 10,
                            backgroundColor: AppTheme.primaryDark.withValues(alpha: 0.15),
                            child: Text(
                              ticket.transferredFrom![0].toUpperCase(),
                              style: const TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.w800,
                                color: AppTheme.primaryDark,
                              ),
                            ),
                          ),
                          const SizedBox(width: 7),
                          Expanded(
                            child: Text(
                              'Offert par ${ticket.transferredFrom}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w700,
                                color: Color(0xFFC2410C),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const Text(
                      'TRANSFERT',
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 1.0,
                        color: AppTheme.ivoryCaption,
                      ),
                    ),
                  ],
                ),
              ),

            // Upper Paper Voucher Body
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 16, 18, 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'CROU KORHOGO · ${ticket.mealType == 'diner' ? 'SOIR' : 'MIDI'} · ${ticket.date}',
                          style: const TextStyle(
                            fontSize: 10,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.1,
                            color: AppTheme.ivoryCaption,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          ticket.dishName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.ivoryInk,
                            height: 1.15,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          ticket.canteenName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 13,
                            color: AppTheme.ivoryMuted,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  // Tilted rubber ink stamp
                  Transform.rotate(
                    angle: -2.0 * math.pi / 180.0,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                      decoration: BoxDecoration(
                        color: isValid
                            ? const Color(0x0AEA580C)
                            : const Color(0x99FEF2F2),
                        borderRadius: BorderRadius.circular(5),
                        border: Border.all(
                          color: isValid ? const Color(0xD9C2410C) : const Color(0xFFB91C1C),
                          width: 2,
                        ),
                      ),
                      child: Column(
                        children: [
                          Text(
                            '${ticket.price} F',
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w900,
                              color: isValid ? const Color(0xFFC2410C) : const Color(0xFFB91C1C),
                              height: 1.05,
                            ),
                          ),
                          Text(
                            isValid ? 'VALIDE' : 'UTILISÉ',
                            style: TextStyle(
                              fontSize: 9,
                              fontWeight: FontWeight.w900,
                              letterSpacing: 1.2,
                              color: isValid ? const Color(0xFFC2410C) : const Color(0xFFB91C1C),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),

            PerforatedNotchDivider(
              notchColor: canvasBg,
              dashColor: const Color(0xFFCBC2AA),
              upperHalfBg: AppTheme.ivoryPaper,
              lowerHalfBg: AppTheme.ivoryPaper,
              notchRadius: 10,
              height: 22,
            ),

            // Bottom Stub Strip
            Container(
              padding: const EdgeInsets.fromLTRB(18, 6, 18, 14),
              color: AppTheme.ivoryStub,
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          isValid ? 'SOUCHE N°' : 'CONSOMMÉ À ${ticket.usedTime ?? 'CE SERVICE'}',
                          style: TextStyle(
                            fontSize: 9.5,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.1,
                            color: isValid ? AppTheme.ivoryCaption : const Color(0xFFB91C1C),
                          ),
                        ),
                        const SizedBox(height: 1),
                        Text(
                          ticket.ticketNumber,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontFamily: 'monospace',
                            fontSize: 12.5,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.ivoryInk,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (isValid && onTransfer != null) ...[
                    Material(
                      color: AppTheme.ivoryPaper,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(11),
                        side: const BorderSide(color: Color(0xFFDAD1B8)),
                      ),
                      child: InkWell(
                        borderRadius: BorderRadius.circular(11),
                        onTap: () {
                          HapticFeedback.lightImpact();
                          onTransfer!();
                        },
                        child: const Padding(
                          padding: EdgeInsets.symmetric(horizontal: 11, vertical: 9),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(Icons.send_rounded, size: 13.5, color: Color(0xFFC2410C)),
                              SizedBox(width: 5),
                              Text(
                                'Offrir',
                                style: TextStyle(
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.w700,
                                  color: AppTheme.ivoryInk,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                  ],
                  Material(
                    color: AppTheme.ivoryInk,
                    borderRadius: BorderRadius.circular(11),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(11),
                      onTap: () {
                        HapticFeedback.lightImpact();
                        onOpen();
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (isValid) ...[
                              const Icon(Icons.qr_code_2_rounded, size: 15, color: Color(0xFFFB923C)),
                              const SizedBox(width: 5),
                            ],
                            Text(
                              isValid ? 'Ouvrir' : 'Voir',
                              style: const TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w700,
                                color: Colors.white,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Fullscreen Dark Blurred Ticket Visual Modal matching `TicketModal.tsx` + `TicketVisual.tsx`
Future<void> showTicketVisualModal({
  required BuildContext context,
  required MealTicket ticket,
  required TicketService ticketService,
  required AuthService authService,
  VoidCallback? onOpenTransfer,
}) async {
  await showGeneralDialog(
    context: context,
    barrierDismissible: true,
    barrierLabel: 'Fermer',
    barrierColor: Colors.transparent,
    transitionDuration: const Duration(milliseconds: 220),
    pageBuilder: (ctx, _, __) => _TicketVisualModal(
      ticket: ticket,
      ticketService: ticketService,
      authService: authService,
      onOpenTransfer: onOpenTransfer,
    ),
  );
}

class _TicketVisualModal extends StatefulWidget {
  final MealTicket ticket;
  final TicketService ticketService;
  final AuthService authService;
  final VoidCallback? onOpenTransfer;

  const _TicketVisualModal({
    required this.ticket,
    required this.ticketService,
    required this.authService,
    this.onOpenTransfer,
  });

  @override
  State<_TicketVisualModal> createState() => _TicketVisualModalState();
}

class _TicketVisualModalState extends State<_TicketVisualModal>
    with SingleTickerProviderStateMixin {
  int _viewMode = 0; // 0 = QR Optique, 1 = Volet papier
  late String _qrData;
  bool _hasLiveQr = false;
  bool _copied = false;
  bool _openingWallet = false;
  Timer? _refreshTimer;
  late AnimationController _progressCtrl;

  static const _officialTicketUrl = '${ApiClient.baseUrl}/official-ticket.jpg';

  @override
  void initState() {
    super.initState();
    _qrData = widget.ticket.qrCodeData.isNotEmpty
        ? widget.ticket.qrCodeData
        : widget.ticket.ticketNumber;
    _progressCtrl = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 25),
    );
    if (widget.ticket.isValid) {
      _refreshLiveQr();
      _refreshTimer = Timer.periodic(const Duration(seconds: 25), (_) {
        if (_viewMode == 0) _refreshLiveQr();
      });
    }
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    _progressCtrl.dispose();
    super.dispose();
  }

  Future<void> _refreshLiveQr() async {
    final res = await widget.ticketService.fetchLiveQr(widget.ticket.ticketNumber);
    if (!mounted) return;
    if (res['success'] == true && res['qrCodeData'] != null) {
      setState(() {
        _qrData = res['qrCodeData'].toString();
        _hasLiveQr = true;
      });
      _progressCtrl.forward(from: 0.0);
    }
  }

  Future<void> _openGoogleWallet() async {
    setState(() => _openingWallet = true);
    final res = await widget.ticketService.fetchWalletPass(widget.ticket.ticketNumber);
    if (!mounted) return;
    setState(() => _openingWallet = false);
    final walletUrl = res['googleWalletUrl']?.toString();
    if (walletUrl != null && walletUrl.isNotEmpty) {
      await launchUrl(Uri.parse(walletUrl), mode: LaunchMode.externalApplication);
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            (res['error'] ?? 'Votre ticket dynamique reste accessible hors ligne ici.').toString(),
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = widget.ticket;
    final isUsed = t.isUsed;
    final stripColor = isUsed
        ? const Color(0xFFB91C1C)
        : t.mealType == 'diner'
            ? const Color(0xFF18181B)
            : const Color(0xFFC2410C);

    return Material(
      color: Colors.transparent,
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 12, sigmaY: 12),
        child: Container(
          color: const Color(0xD9000000),
          child: SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    children: [
                      // Top-right Fermer X pill
                      Align(
                        alignment: Alignment.centerRight,
                        child: GestureDetector(
                          onTap: () {
                            HapticFeedback.lightImpact();
                            Navigator.pop(context);
                          },
                          child: Container(
                            height: 44,
                            padding: const EdgeInsets.symmetric(horizontal: 16),
                            decoration: BoxDecoration(
                              color: Colors.white,
                              borderRadius: BorderRadius.circular(22),
                              boxShadow: [
                                BoxShadow(
                                  color: Colors.black.withValues(alpha: 0.28),
                                  blurRadius: 16,
                                ),
                              ],
                            ),
                            child: const Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  'Fermer',
                                  style: TextStyle(
                                    color: Color(0xFF1D1D1F),
                                    fontSize: 15,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                SizedBox(width: 6),
                                Icon(Icons.close_rounded, color: Color(0xFF1D1D1F), size: 18),
                              ],
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 12),

                      // Ivory Security Paper Card
                      Container(
                        decoration: BoxDecoration(
                          color: AppTheme.ivoryPaper,
                          borderRadius: BorderRadius.circular(22),
                          border: Border.all(
                            color: isUsed ? const Color(0xBFB91C1C) : const Color(0xFFE4DECB),
                            width: isUsed ? 2 : 1,
                          ),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.black.withValues(alpha: 0.45),
                              blurRadius: 48,
                              offset: const Offset(0, 20),
                            ),
                          ],
                        ),
                        clipBehavior: Clip.antiAlias,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            GuillocheStrip(baseColor: stripColor, height: 10),

                            // Printed Official Masthead
                            Container(
                              padding: const EdgeInsets.fromLTRB(18, 16, 18, 14),
                              decoration: const BoxDecoration(
                                border: Border(bottom: BorderSide(color: Color(0xFFE5DEC9))),
                              ),
                              child: Column(
                                children: [
                                  Row(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            const Text(
                                              'CROU KORHOGO · RESTAURANT UPGC',
                                              style: TextStyle(
                                                fontSize: 10,
                                                fontWeight: FontWeight.w700,
                                                letterSpacing: 1.4,
                                                color: AppTheme.ivoryCaption,
                                              ),
                                            ),
                                            const SizedBox(height: 3),
                                            Row(
                                              children: [
                                                if (isUsed) ...[
                                                  const Icon(Icons.cancel_outlined, color: Color(0xFFB91C1C), size: 19),
                                                  const SizedBox(width: 5),
                                                ],
                                                Expanded(
                                                  child: Text(
                                                    isUsed ? 'SOUCHE CONSOMMÉE' : 'BON DE REPAS OFFICIEL',
                                                    style: TextStyle(
                                                      fontSize: 17.5,
                                                      fontWeight: FontWeight.w900,
                                                      letterSpacing: -0.3,
                                                      color: isUsed ? const Color(0xFF991B1B) : AppTheme.ivoryInk,
                                                    ),
                                                  ),
                                                ),
                                              ],
                                            ),
                                            const SizedBox(height: 3),
                                            Text(
                                              '${t.mealType == 'dejeuner' ? 'Service Midi · 11h30–14h30' : 'Service Soir · 18h30–21h00'} · ${t.date}',
                                              style: const TextStyle(
                                                fontSize: 12,
                                                fontWeight: FontWeight.w600,
                                                color: AppTheme.ivoryMuted,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                      const SizedBox(width: 10),
                                      Transform.rotate(
                                        angle: -3.0 * math.pi / 180.0,
                                        child: Container(
                                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                          decoration: BoxDecoration(
                                            color: isUsed
                                                ? const Color(0xB3FEF2F2)
                                                : const Color(0x0AEA580C),
                                            borderRadius: BorderRadius.circular(6),
                                            border: Border.all(
                                              color: isUsed ? const Color(0xCCB91C1C) : const Color(0xD9C2410C),
                                              width: 2,
                                            ),
                                          ),
                                          child: Column(
                                            children: [
                                              Text(
                                                isUsed ? 'ANNULÉ' : 'SUBVENTIONNÉ',
                                                style: TextStyle(
                                                  fontSize: 8.5,
                                                  fontWeight: FontWeight.w900,
                                                  letterSpacing: 1.4,
                                                  color: isUsed ? const Color(0xFFB91C1C) : const Color(0xFFC2410C),
                                                ),
                                              ),
                                              Text(
                                                '${t.price} F',
                                                style: TextStyle(
                                                  fontSize: 15,
                                                  fontWeight: FontWeight.w900,
                                                  color: isUsed ? const Color(0xFFB91C1C) : const Color(0xFFC2410C),
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),

                                  const SizedBox(height: 14),

                                  // QR Optique / Volet papier switcher
                                  Container(
                                    padding: const EdgeInsets.all(4),
                                    decoration: BoxDecoration(
                                      color: const Color(0xFFEFEADD),
                                      borderRadius: BorderRadius.circular(12),
                                      border: Border.all(color: const Color(0xFFE2DAC3)),
                                    ),
                                    child: Row(
                                      children: [
                                        _PaperModeTab(
                                          icon: Icons.qr_code_2_rounded,
                                          label: 'QR Optique',
                                          active: _viewMode == 0,
                                          onTap: () => setState(() => _viewMode = 0),
                                        ),
                                        _PaperModeTab(
                                          icon: Icons.visibility_outlined,
                                          label: 'Volet papier',
                                          active: _viewMode == 1,
                                          onTap: () => setState(() => _viewMode = 1),
                                        ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                            ),

                            // Body: View 0 = Optical QR, View 1 = Volet Papier
                            if (_viewMode == 0)
                              Container(
                                color: AppTheme.ivoryPaper,
                                padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
                                child: Column(
                                  children: [
                                    // Framed QR with optical corner reticle brackets
                                    Container(
                                      padding: const EdgeInsets.all(16),
                                      decoration: BoxDecoration(
                                        color: Colors.white,
                                        borderRadius: BorderRadius.circular(14),
                                        border: Border.all(color: const Color(0xFFDCD4BE)),
                                      ),
                                      child: Stack(
                                        alignment: Alignment.center,
                                        children: [
                                          SizedBox(
                                            width: 214,
                                            height: 214,
                                            child: Stack(
                                              children: [
                                                Center(
                                                  child: Opacity(
                                                    opacity: isUsed ? 0.2 : 1.0,
                                                    child: QrImageView(
                                                      data: _qrData,
                                                      version: QrVersions.auto,
                                                      size: 200,
                                                      backgroundColor: Colors.white,
                                                    ),
                                                  ),
                                                ),
                                                const Positioned(top: 0, left: 0, child: _ReticleCorner(top: true, left: true)),
                                                const Positioned(top: 0, right: 0, child: _ReticleCorner(top: true, left: false)),
                                                const Positioned(bottom: 0, left: 0, child: _ReticleCorner(top: false, left: true)),
                                                const Positioned(bottom: 0, right: 0, child: _ReticleCorner(top: false, left: false)),
                                              ],
                                            ),
                                          ),
                                          if (isUsed)
                                            Transform.rotate(
                                              angle: -12 * math.pi / 180,
                                              child: Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                                                decoration: BoxDecoration(
                                                  color: const Color(0xF2FFFFFF),
                                                  borderRadius: BorderRadius.circular(8),
                                                  border: Border.all(color: const Color(0xFFB91C1C), width: 3.5),
                                                ),
                                                child: const Text(
                                                  'UTILISÉ',
                                                  style: TextStyle(
                                                    color: Color(0xFFB91C1C),
                                                    fontSize: 15,
                                                    fontWeight: FontWeight.w900,
                                                    letterSpacing: 2.2,
                                                  ),
                                                ),
                                              ),
                                            ),
                                        ],
                                      ),
                                    ),
                                    const SizedBox(height: 12),
                                    const Text(
                                      'Présentez cette fenêtre optique au lecteur du tourniquet.',
                                      textAlign: TextAlign.center,
                                      style: TextStyle(
                                        fontSize: 12.5,
                                        fontWeight: FontWeight.w500,
                                        color: AppTheme.ivoryMuted,
                                      ),
                                    ),
                                    if (!isUsed && _hasLiveQr) ...[
                                      const SizedBox(height: 10),
                                      SizedBox(
                                        width: 204,
                                        child: Column(
                                          children: [
                                            const Row(
                                              mainAxisAlignment: MainAxisAlignment.center,
                                              children: [
                                                Icon(Icons.verified_user_outlined, size: 14, color: Color(0xFFC2410C)),
                                                SizedBox(width: 5),
                                                Text(
                                                  'Signature cryptographique active',
                                                  style: TextStyle(
                                                    fontSize: 11,
                                                    fontWeight: FontWeight.w700,
                                                    color: AppTheme.ivoryMuted,
                                                  ),
                                                ),
                                              ],
                                            ),
                                            const SizedBox(height: 6),
                                            ClipRRect(
                                              borderRadius: BorderRadius.circular(4),
                                              child: AnimatedBuilder(
                                                animation: _progressCtrl,
                                                builder: (_, __) => LinearProgressIndicator(
                                                  value: 1.0 - _progressCtrl.value,
                                                  minHeight: 4,
                                                  backgroundColor: Colors.black.withValues(alpha: 0.08),
                                                  valueColor: const AlwaysStoppedAnimation(Color(0xFFC2410C)),
                                                ),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                              )
                            else
                              Container(
                                color: const Color(0xFF1C1917),
                                padding: const EdgeInsets.all(16),
                                child: ClipRRect(
                                  borderRadius: BorderRadius.circular(14),
                                  child: AspectRatio(
                                    aspectRatio: 16 / 10,
                                    child: Image.network(
                                      _officialTicketUrl,
                                      fit: BoxFit.cover,
                                      errorBuilder: (_, __, ___) => Container(
                                        color: AppTheme.ivoryStub,
                                        padding: const EdgeInsets.all(16),
                                        child: Column(
                                          mainAxisAlignment: MainAxisAlignment.center,
                                          children: [
                                            const Text(
                                              'CROU DE KORHOGO • VOLET PAPIER',
                                              style: TextStyle(
                                                fontSize: 12,
                                                fontWeight: FontWeight.w900,
                                                color: Color(0xFFC2410C),
                                                letterSpacing: 1.2,
                                              ),
                                            ),
                                            const SizedBox(height: 8),
                                            Text(
                                              t.ticketNumber,
                                              style: const TextStyle(
                                                fontFamily: 'monospace',
                                                fontSize: 16,
                                                fontWeight: FontWeight.w900,
                                                color: AppTheme.ivoryInk,
                                              ),
                                            ),
                                            const SizedBox(height: 4),
                                            Text(
                                              '${t.dishName} • 200 FCFA',
                                              style: const TextStyle(fontSize: 12.5, color: AppTheme.ivoryMuted),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),

                            const PerforatedNotchDivider(
                              notchColor: Color(0xD9000000),
                              dashColor: Color(0xFFC7BFA8),
                              upperHalfBg: AppTheme.ivoryPaper,
                              lowerHalfBg: AppTheme.ivoryStub,
                              notchRadius: 11,
                              height: 24,
                            ),

                            // Printed Stub Metadata & Actions
                            Container(
                              color: AppTheme.ivoryStub,
                              padding: const EdgeInsets.fromLTRB(18, 6, 18, 18),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  const Text(
                                    'MENU SÉLECTIONNÉ',
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: FontWeight.w700,
                                      letterSpacing: 1.2,
                                      color: AppTheme.ivoryCaption,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    t.dishName,
                                    style: const TextStyle(
                                      fontSize: 17,
                                      fontWeight: FontWeight.w800,
                                      color: AppTheme.ivoryInk,
                                    ),
                                  ),
                                  const SizedBox(height: 3),
                                  Row(
                                    children: [
                                      const Icon(Icons.location_on_outlined, size: 14, color: Color(0xFFC2410C)),
                                      const SizedBox(width: 5),
                                      Expanded(
                                        child: Text(
                                          t.canteenName,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: const TextStyle(fontSize: 13, color: AppTheme.ivoryMuted),
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 12),

                                  // Copyable serial
                                  Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                                    decoration: BoxDecoration(
                                      color: AppTheme.ivoryPaper,
                                      borderRadius: BorderRadius.circular(12),
                                      border: Border.all(color: const Color(0xFFDED6BF)),
                                    ),
                                    child: Row(
                                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                      children: [
                                        Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            const Text(
                                              'N° DE SOUCHE',
                                              style: TextStyle(
                                                fontSize: 9.5,
                                                fontWeight: FontWeight.w700,
                                                letterSpacing: 1.2,
                                                color: AppTheme.ivoryCaption,
                                              ),
                                            ),
                                            Text(
                                              t.ticketNumber,
                                              style: const TextStyle(
                                                fontFamily: 'monospace',
                                                fontSize: 13.5,
                                                fontWeight: FontWeight.w800,
                                                color: AppTheme.ivoryInk,
                                              ),
                                            ),
                                          ],
                                        ),
                                        IconButton(
                                          onPressed: () {
                                            HapticFeedback.lightImpact();
                                            Clipboard.setData(ClipboardData(text: t.ticketNumber));
                                            setState(() => _copied = true);
                                            Timer(const Duration(seconds: 2), () {
                                              if (mounted) setState(() => _copied = false);
                                            });
                                          },
                                          icon: Icon(
                                            _copied ? Icons.check_rounded : Icons.copy_rounded,
                                            size: 18,
                                            color: _copied ? const Color(0xFF047857) : AppTheme.ivoryMuted,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(height: 12),

                                  // Action Row: Valide badge + Offrir + Carte + Share
                                  Wrap(
                                    spacing: 8,
                                    runSpacing: 8,
                                    children: [
                                      if (isUsed)
                                        Container(
                                          height: 44,
                                          padding: const EdgeInsets.symmetric(horizontal: 14),
                                          decoration: BoxDecoration(
                                            color: const Color(0xFFB91C1C),
                                            borderRadius: BorderRadius.circular(14),
                                          ),
                                          child: Row(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              const Icon(Icons.report_problem_outlined, color: Colors.white, size: 16),
                                              const SizedBox(width: 6),
                                              Text(
                                                'Consommé à ${t.usedTime ?? 'ce service'}',
                                                style: const TextStyle(
                                                  color: Colors.white,
                                                  fontSize: 12.5,
                                                  fontWeight: FontWeight.w800,
                                                ),
                                              ),
                                            ],
                                          ),
                                        )
                                      else
                                        Container(
                                          height: 44,
                                          padding: const EdgeInsets.symmetric(horizontal: 12),
                                          decoration: BoxDecoration(
                                            color: const Color(0xFFECFDF5),
                                            borderRadius: BorderRadius.circular(14),
                                            border: Border.all(color: const Color(0xFF6EE7B7)),
                                          ),
                                          child: const Row(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              Icon(Icons.verified_user_outlined, size: 15, color: Color(0xFF047857)),
                                              SizedBox(width: 5),
                                              Text(
                                                'Valide au tourniquet',
                                                style: TextStyle(
                                                  fontSize: 12,
                                                  fontWeight: FontWeight.w700,
                                                  color: Color(0xFF064E3B),
                                                ),
                                              ),
                                            ],
                                          ),
                                        ),

                                      if (!isUsed && widget.onOpenTransfer != null)
                                        SizedBox(
                                          height: 44,
                                          child: ElevatedButton.icon(
                                            onPressed: () {
                                              Navigator.pop(context);
                                              widget.onOpenTransfer!();
                                            },
                                            icon: const Icon(Icons.send_rounded, size: 15),
                                            label: const Text('Offrir', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                                            style: ElevatedButton.styleFrom(
                                              backgroundColor: AppTheme.primary,
                                              padding: const EdgeInsets.symmetric(horizontal: 14),
                                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                                            ),
                                          ),
                                        ),

                                      if (!isUsed)
                                        SizedBox(
                                          height: 44,
                                          child: ElevatedButton.icon(
                                            onPressed: _openingWallet ? null : _openGoogleWallet,
                                            icon: const Icon(Icons.wallet_rounded, size: 16, color: Color(0xFFFB923C)),
                                            label: const Text('Carte', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                                            style: ElevatedButton.styleFrom(
                                              backgroundColor: AppTheme.ivoryInk,
                                              padding: const EdgeInsets.symmetric(horizontal: 14),
                                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                                            ),
                                          ),
                                        ),

                                      SizedBox(
                                        width: 44,
                                        height: 44,
                                        child: Material(
                                          color: AppTheme.ivoryPaper,
                                          shape: RoundedRectangleBorder(
                                            borderRadius: BorderRadius.circular(14),
                                            side: const BorderSide(color: Color(0xFFDED6BF)),
                                          ),
                                          child: InkWell(
                                            borderRadius: BorderRadius.circular(14),
                                            onTap: () {
                                              Clipboard.setData(
                                                ClipboardData(
                                                  text: 'Ticket CROU ${t.dishName} (${t.mealLabel}) — N° ${t.ticketNumber}',
                                                ),
                                              );
                                              ScaffoldMessenger.of(context).showSnackBar(
                                                const SnackBar(content: Text('Référence du ticket copiée.')),
                                              );
                                            },
                                            child: const Icon(Icons.share_outlined, size: 18, color: AppTheme.ivoryInk),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _PaperModeTab extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _PaperModeTab({
    required this.icon,
    required this.label,
    required this.active,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          height: 36,
          decoration: BoxDecoration(
            color: active ? AppTheme.ivoryPaper : Colors.transparent,
            borderRadius: BorderRadius.circular(9),
            border: active ? Border.all(color: const Color(0xFFDED5BC)) : null,
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 15, color: const Color(0xFFC2410C)),
              const SizedBox(width: 6),
              Text(
                label,
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w700,
                  color: active ? AppTheme.ivoryInk : AppTheme.ivoryMuted,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ReticleCorner extends StatelessWidget {
  final bool top;
  final bool left;
  const _ReticleCorner({required this.top, required this.left});

  @override
  Widget build(BuildContext context) {
    const borderSide = BorderSide(color: Color(0x6618181B), width: 2);
    return Container(
      width: 12,
      height: 12,
      decoration: BoxDecoration(
        border: Border(
          top: top ? borderSide : BorderSide.none,
          bottom: !top ? borderSide : BorderSide.none,
          left: left ? borderSide : BorderSide.none,
          right: !left ? borderSide : BorderSide.none,
        ),
      ),
    );
  }
}

/// Transfer Ticket Modal usable from Home Pass Card, Tickets List, Ticket Modal, and Profile
Future<void> showTransferTicketDialog({
  required BuildContext context,
  required TicketService ticketService,
  MealTicket? initialTicket,
}) async {
  final valid = ticketService.validTickets;
  if (valid.isEmpty) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Vous n’avez aucun ticket valide à offrir pour le moment.'),
        backgroundColor: AppTheme.warning,
      ),
    );
    return;
  }

  await showDialog<void>(
    context: context,
    builder: (ctx) => _TransferTicketDialog(
      ticketService: ticketService,
      validTickets: valid,
      initialTicket: initialTicket,
    ),
  );
}

class _TransferTicketDialog extends StatefulWidget {
  final TicketService ticketService;
  final List<MealTicket> validTickets;
  final MealTicket? initialTicket;

  const _TransferTicketDialog({
    required this.ticketService,
    required this.validTickets,
    this.initialTicket,
  });

  @override
  State<_TransferTicketDialog> createState() => _TransferTicketDialogState();
}

class _TransferTicketDialogState extends State<_TransferTicketDialog> {
  final TextEditingController _matCtrl = TextEditingController();
  late String _selectedTicketNumber;
  Timer? _debounce;

  bool _lookingUp = false;
  bool _hasSearched = false;
  String? _foundMatricule;
  String? _foundName;
  String? _foundCampus;
  String? _foundPhotoUrl;

  bool _sending = false;
  String? _errorMessage;

  // Success screen state
  String? _successRecipientName;
  String? _successRecipientMat;
  String? _successRecipientPhotoUrl;
  String? _successTicketNumber;

  @override
  void initState() {
    super.initState();
    _selectedTicketNumber =
        (widget.initialTicket != null && widget.initialTicket!.isValid)
            ? widget.initialTicket!.ticketNumber
            : widget.validTickets.first.ticketNumber;
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _matCtrl.dispose();
    super.dispose();
  }

  void _onMatriculeChanged(String value) {
    _debounce?.cancel();
    final clean = value.trim().toUpperCase();
    setState(() {
      _errorMessage = null;
      if (clean.length < 3) {
        _lookingUp = false;
        _hasSearched = false;
        _foundMatricule = null;
        _foundName = null;
        _foundCampus = null;
        _foundPhotoUrl = null;
      }
    });
    if (clean.length < 3) return;

    _debounce = Timer(const Duration(milliseconds: 400), () {
      unawaited(_runLookup(clean));
    });
  }

  Future<void> _runLookup(String cleanMat) async {
    if (!mounted) return;
    setState(() {
      _lookingUp = true;
      _hasSearched = false;
    });
    try {
      final res = await widget.ticketService.lookupRecipient(cleanMat);
      if (!mounted) return;
      if (_matCtrl.text.trim().toUpperCase() != cleanMat) return;
      setState(() {
        _lookingUp = false;
        _hasSearched = true;
        if (res['found'] == true) {
          _foundMatricule = (res['matricule'] ?? cleanMat).toString().toUpperCase();
          _foundName = (res['displayName'] ?? 'Étudiant ($cleanMat)').toString();
          _foundCampus = (res['campus'] ?? 'Campus UPGC Korhogo').toString();
          final p = (res['photoURL'] ?? '').toString().trim();
          _foundPhotoUrl = p.isNotEmpty ? p : null;
        } else {
          _foundMatricule = null;
          _foundName = null;
          _foundCampus = null;
          _foundPhotoUrl = null;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _lookingUp = false;
        _hasSearched = true;
        _foundMatricule = null;
        _foundName = null;
        _foundCampus = null;
        _foundPhotoUrl = null;
      });
    }
  }

  Future<void> _submitTransfer() async {
    final cleanMat = _matCtrl.text.trim().toUpperCase();
    if (cleanMat.length < 4) {
      setState(() => _errorMessage = 'Saisissez un matricule valide (au moins 4 caractères).');
      return;
    }
    setState(() {
      _sending = true;
      _errorMessage = null;
    });
    final res = await widget.ticketService.transferTicket(
      ticketNumber: _selectedTicketNumber,
      recipientMatricule: cleanMat,
    );
    if (!mounted) return;
    if (res['success'] == true) {
      HapticFeedback.mediumImpact();
      setState(() {
        _sending = false;
        _successTicketNumber = _selectedTicketNumber;
        _successRecipientMat = (res['recipientMatricule'] ?? cleanMat).toString();
        _successRecipientName = (res['recipientName'] ?? _foundName ?? 'Étudiant ($cleanMat)').toString();
        final respPhoto = (res['recipientPhotoURL'] ?? '').toString().trim();
        _successRecipientPhotoUrl = respPhoto.isNotEmpty ? respPhoto : _foundPhotoUrl;
      });
    } else {
      HapticFeedback.heavyImpact();
      setState(() {
        _sending = false;
        _errorMessage = (res['message'] ?? 'Transfert impossible.').toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;

    if (_successRecipientMat != null) {
      return AlertDialog(
        backgroundColor: c.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(26)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 6),
            Stack(
              clipBehavior: Clip.none,
              children: [
                StudentAvatar(
                  photoURL: _successRecipientPhotoUrl,
                  displayName: _successRecipientName ?? 'Étudiant',
                  size: 76,
                  isCircle: true,
                  borderColor: AppTheme.success.withValues(alpha: 0.3),
                  borderWidth: 3,
                ),
                Positioned(
                  bottom: -2,
                  right: -2,
                  child: Container(
                    width: 28,
                    height: 28,
                    decoration: BoxDecoration(
                      color: AppTheme.success,
                      shape: BoxShape.circle,
                      border: Border.all(color: c.surface, width: 2),
                    ),
                    child: const Icon(Icons.check_rounded, color: Colors.white, size: 17),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            Text(
              'Ticket transféré',
              style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: c.fg),
            ),
            const SizedBox(height: 6),
            Text(
              'Crédité immédiatement sur le compte de $_successRecipientName.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 14, color: c.fgSecondary, height: 1.35),
            ),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: c.bg,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: c.border),
              ),
              child: Column(
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text('Bénéficiaire :', style: TextStyle(fontSize: 13, color: c.fgSecondary)),
                      Text(
                        _successRecipientMat!,
                        style: TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: c.fg),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text('N° série :', style: TextStyle(fontSize: 13, color: c.fgSecondary)),
                      Text(
                        _successTicketNumber ?? _selectedTicketNumber,
                        style: const TextStyle(
                          fontSize: 13,
                          fontFamily: 'monospace',
                          fontWeight: FontWeight.w800,
                          color: AppTheme.primary,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              height: 48,
              child: FilledButton(
                style: FilledButton.styleFrom(backgroundColor: AppTheme.primary),
                onPressed: () => Navigator.pop(context),
                child: const Text('Terminer', style: TextStyle(fontWeight: FontWeight.w800)),
              ),
            ),
          ],
        ),
      );
    }

    final cleanInput = _matCtrl.text.trim().toUpperCase();

    return AlertDialog(
      backgroundColor: c.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(26)),
      title: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: AppTheme.primary,
              borderRadius: BorderRadius.circular(12),
            ),
            child: const Icon(Icons.send_rounded, color: Colors.white, size: 19),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              'Offrir un ticket',
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: c.fg),
            ),
          ),
        ],
      ),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (widget.validTickets.length == 1)
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: c.bg,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: c.border),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            widget.validTickets.first.dishName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700, color: c.fg),
                          ),
                          Text(
                            'N° ${widget.validTickets.first.ticketNumber}',
                            style: TextStyle(
                              fontSize: 12,
                              fontFamily: 'monospace',
                              color: c.fgSecondary,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const Text(
                      '200 F',
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w800,
                        color: AppTheme.primary,
                      ),
                    ),
                  ],
                ),
              )
            else
              DropdownButtonFormField<String>(
                value: _selectedTicketNumber,
                isExpanded: true,
                dropdownColor: c.surface,
                decoration: InputDecoration(
                  labelText: 'Ticket à offrir (${widget.validTickets.length})',
                  filled: true,
                  fillColor: c.bg,
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
                ),
                items: widget.validTickets
                    .map(
                      (t) => DropdownMenuItem(
                        value: t.ticketNumber,
                        child: Text(
                          '${t.dishName} · N° ${t.ticketNumber}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    )
                    .toList(),
                onChanged: (val) {
                  if (val != null) setState(() => _selectedTicketNumber = val);
                },
              ),
            const SizedBox(height: 14),
            TextField(
              controller: _matCtrl,
              textCapitalization: TextCapitalization.characters,
              decoration: InputDecoration(
                labelText: 'Matricule du bénéficiaire *',
                hintText: 'Ex : C10525200814',
                prefixIcon: const Icon(Icons.person_outline_rounded),
                suffixIcon: _lookingUp
                    ? const Padding(
                        padding: EdgeInsets.all(12),
                        child: SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: AppTheme.primary,
                          ),
                        ),
                      )
                    : null,
              ),
              onChanged: _onMatriculeChanged,
            ),
            if (_foundName != null) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppTheme.success.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: AppTheme.success.withValues(alpha: 0.3)),
                ),
                child: Row(
                  children: [
                    StudentAvatar(
                      photoURL: _foundPhotoUrl,
                      displayName: _foundName!,
                      size: 46,
                      isCircle: true,
                      borderColor: AppTheme.success.withValues(alpha: 0.35),
                      borderWidth: 2,
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              const Icon(Icons.check_circle_rounded, size: 16, color: AppTheme.success),
                              const SizedBox(width: 5),
                              Expanded(
                                child: Text(
                                  _foundName!,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    fontWeight: FontWeight.w800,
                                    color: c.fg,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 2),
                          Text(
                            '${_foundMatricule ?? cleanInput}${(_foundCampus ?? '').isNotEmpty ? ' · $_foundCampus' : ''}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12, color: c.fgSecondary),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ] else if (cleanInput.length >= 4 && _hasSearched && !_lookingUp) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.all(11),
                decoration: BoxDecoration(
                  color: AppTheme.warning.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: AppTheme.warning.withValues(alpha: 0.25)),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.check_circle_outline_rounded, size: 17, color: AppTheme.warning),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Sera attribué au matricule $cleanInput.',
                        style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.fg),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            if (_errorMessage != null) ...[
              const SizedBox(height: 10),
              Text(
                _errorMessage!,
                style: const TextStyle(color: AppTheme.danger, fontSize: 12.5, fontWeight: FontWeight.w600),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _sending ? null : () => Navigator.pop(context),
          child: const Text('Annuler'),
        ),
        ElevatedButton(
          style: ElevatedButton.styleFrom(minimumSize: const Size(44, 44)),
          onPressed: _sending ? null : _submitTransfer,
          child: _sending
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                )
              : const Text('Confirmer le don'),
        ),
      ],
    );
  }
}

/// Reusable Receipts & Monthly Summary Bottom Sheet
Future<void> showReceiptsBottomSheet({
  required BuildContext context,
  required TicketService ticketService,
}) async {
  final c = context.pColors;
  await showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    backgroundColor: c.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
    ),
    builder: (_) => _ReceiptsSheetBody(ticketService: ticketService),
  );
}

class _ReceiptsSheetBody extends StatefulWidget {
  final TicketService ticketService;
  const _ReceiptsSheetBody({required this.ticketService});

  @override
  State<_ReceiptsSheetBody> createState() => _ReceiptsSheetBodyState();
}

class _ReceiptsSheetBodyState extends State<_ReceiptsSheetBody> {
  bool _loading = true;
  List<StudentReceipt> _receipts = [];
  ReceiptsSummary? _summary;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final res = await widget.ticketService.fetchReceipts();
    if (!mounted) return;
    setState(() {
      _loading = false;
      _receipts = (res['receipts'] as List<StudentReceipt>?) ?? [];
      _summary = res['summary'] as ReceiptsSummary?;
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.72,
      maxChildSize: 0.92,
      builder: (_, ctrl) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 14, 20, 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: 14),
                decoration: BoxDecoration(
                  color: c.fgTertiary.withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            Text(
              'Mes Reçus & Dépenses',
              style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: c.fg),
            ),
            const SizedBox(height: 12),
            if (_loading)
              const Expanded(child: Center(child: CircularProgressIndicator(color: AppTheme.primary)))
            else ...[
              if (_summary != null)
                Container(
                  padding: const EdgeInsets.all(15),
                  margin: const EdgeInsets.only(bottom: 14),
                  decoration: BoxDecoration(
                    color: c.bg,
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: c.border),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(_summary!.monthLabel, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.fg)),
                          Text(
                            '${_summary!.ticketsBoughtCount} tickets achetés',
                            style: TextStyle(fontSize: 12, color: c.fgSecondary),
                          ),
                        ],
                      ),
                      Text(
                        '${formatFrenchInt(_summary!.totalSpentFcfa)} FCFA',
                        style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: AppTheme.primary),
                      ),
                    ],
                  ),
                ),
              Expanded(
                child: _receipts.isEmpty
                    ? Center(
                        child: Text(
                          'Aucun reçu enregistré pour le moment.',
                          style: TextStyle(color: c.fgSecondary),
                        ),
                      )
                    : ListView.separated(
                        controller: ctrl,
                        itemCount: _receipts.length,
                        separatorBuilder: (_, __) => const SizedBox(height: 10),
                        itemBuilder: (_, i) {
                          final r = _receipts[i];
                          return IosCard(
                            radius: 18,
                            padding: const EdgeInsets.all(14),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        '${r.ticketCount} ticket(s) · ${r.paymentMethod}',
                                        style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.fg),
                                      ),
                                      const SizedBox(height: 2),
                                      Text(
                                        '${r.displayDate} ${r.displayTime} · Réf ${r.reference}',
                                        style: TextStyle(fontSize: 11.5, color: c.fgSecondary),
                                      ),
                                    ],
                                  ),
                                ),
                                Text(
                                  '${formatFrenchInt(r.amountFcfa)} F',
                                  style: const TextStyle(
                                    fontSize: 15,
                                    fontWeight: FontWeight.w800,
                                    color: AppTheme.primary,
                                  ),
                                ),
                              ],
                            ),
                          );
                        },
                      ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
