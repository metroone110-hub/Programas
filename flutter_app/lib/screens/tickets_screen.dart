import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../services/auth_service.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';
import '../widgets/passage_tourniquet_card.dart';
import '../widgets/ticket_widgets.dart';

/// Exact replica of `TicketsView.tsx`
class TicketsScreen extends StatefulWidget {
  final AuthService authService;
  final TicketService ticketService;
  final VoidCallback? onGoToHomeBuy;

  const TicketsScreen({
    super.key,
    required this.authService,
    required this.ticketService,
    this.onGoToHomeBuy,
  });

  @override
  State<TicketsScreen> createState() => _TicketsScreenState();
}

class _TicketsScreenState extends State<TicketsScreen> {
  int _filterIndex = 0; // 0 = Valides, 1 = Historique, 2 = Tous
  bool _syncing = false;

  Future<void> _sync() async {
    HapticFeedback.lightImpact();
    setState(() => _syncing = true);
    await widget.authService.syncProfile();
    if (mounted) setState(() => _syncing = false);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final validTickets = widget.ticketService.validTickets;
    final usedTickets = widget.ticketService.usedTickets;
    final allTickets = widget.ticketService.tickets;

    final displayed = switch (_filterIndex) {
      0 => validTickets,
      1 => usedTickets,
      _ => allTickets,
    };

    return RefreshIndicator(
      color: AppTheme.primary,
      onRefresh: () => widget.authService.syncProfile(),
      child: CupertinoScrollbar(
        thickness: 3,
        radius: const Radius.circular(8),
        child: ListView(
          physics: const BouncingScrollPhysics(
            parent: AlwaysScrollableScrollPhysics(),
          ),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
          children: [
            // Header Row matching TicketsView.tsx
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Mes tickets',
                        style: TextStyle(
                          fontSize: 34,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.6,
                          height: 1.05,
                          color: c.fg,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '${validTickets.length} ticket${validTickets.length > 1 ? 's' : ''} valide${validTickets.length > 1 ? 's' : ''} · 200 FCFA',
                        style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          letterSpacing: -0.2,
                          color: c.fgSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Material(
                      color: c.surface,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(22),
                        side: BorderSide(color: c.border),
                      ),
                      child: InkWell(
                        borderRadius: BorderRadius.circular(22),
                        onTap: () {
                          HapticFeedback.lightImpact();
                          showReceiptsBottomSheet(
                            context: context,
                            ticketService: widget.ticketService,
                          );
                        },
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(
                            minWidth: 44,
                            minHeight: 44,
                          ),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 14,
                              vertical: 10,
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(
                                  Icons.receipt_long_rounded,
                                  size: 17,
                                  color: AppTheme.primary,
                                ),
                                const SizedBox(width: 6),
                                Text(
                                  'Reçus',
                                  style: TextStyle(
                                    fontSize: 14,
                                    fontWeight: FontWeight.w700,
                                    color: c.fg,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Material(
                      color: c.surface,
                      shape: CircleBorder(side: BorderSide(color: c.border)),
                      child: InkWell(
                        customBorder: const CircleBorder(),
                        onTap: _syncing ? null : _sync,
                        child: SizedBox(
                          width: 44,
                          height: 44,
                          child: _syncing
                              ? const Padding(
                                  padding: EdgeInsets.all(12),
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: AppTheme.primary,
                                  ),
                                )
                              : Icon(Icons.sync_rounded, size: 19, color: c.fg),
                        ),
                      ),
                    ),
                    if (validTickets.isNotEmpty) ...[
                      const SizedBox(width: 6),
                      Material(
                        color: AppTheme.primary,
                        borderRadius: BorderRadius.circular(22),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(22),
                          onTap: () {
                            HapticFeedback.lightImpact();
                            showTransferTicketDialog(
                              context: context,
                              ticketService: widget.ticketService,
                            );
                          },
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(
                              minWidth: 44,
                              minHeight: 44,
                            ),
                            child: const Padding(
                              padding: EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 10,
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(
                                    Icons.send_rounded,
                                    size: 16,
                                    color: Colors.white,
                                  ),
                                  SizedBox(width: 6),
                                  Text(
                                    'Offrir',
                                    style: TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w700,
                                      color: Colors.white,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ],
            ),

            const SizedBox(height: 16),

            // 3-Segment Orange Pill Filter: Valides (n) | Historique (n) | Tous (n)
            Container(
              padding: const EdgeInsets.all(5),
              decoration: BoxDecoration(
                color: c.surface,
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: c.border),
              ),
              child: Row(
                children: [
                  _FilterTabBtn(
                    label: 'Valides (${validTickets.length})',
                    active: _filterIndex == 0,
                    onTap: () => setState(() => _filterIndex = 0),
                  ),
                  _FilterTabBtn(
                    label: 'Historique (${usedTickets.length})',
                    active: _filterIndex == 1,
                    onTap: () => setState(() => _filterIndex = 1),
                  ),
                  _FilterTabBtn(
                    label: 'Tous (${allTickets.length})',
                    active: _filterIndex == 2,
                    onTap: () => setState(() => _filterIndex = 2),
                  ),
                ],
              ),
            ),

            const SizedBox(height: 14),

            // Passage Tourniquet (Saisie du code tourniquet + validation GPS)
            PassageTourniquetCard(
              authService: widget.authService,
              ticketService: widget.ticketService,
            ),

            const SizedBox(height: 16),

            if (displayed.isEmpty)
              IosCard(
                padding: const EdgeInsets.symmetric(
                  horizontal: 24,
                  vertical: 34,
                ),
                child: Column(
                  children: [
                    Container(
                      width: 64,
                      height: 64,
                      decoration: BoxDecoration(
                        color: AppTheme.primary.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: const Icon(
                        Icons.qr_code_2_rounded,
                        color: AppTheme.primary,
                        size: 32,
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      _filterIndex == 0
                          ? 'Aucun ticket valide'
                          : _filterIndex == 1
                              ? 'Aucun ticket consommé'
                              : 'Aucun ticket enregistré',
                      style: TextStyle(
                        fontSize: 21,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.3,
                        color: c.fg,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      _filterIndex == 0
                          ? 'Commandez vos tickets repas subventionnés à 200 FCFA en quelques secondes.'
                          : 'Vos passages validés aux tourniquets du réfectoire apparaîtront ici.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 15,
                        color: c.fgSecondary,
                        height: 1.4,
                      ),
                    ),
                    if (_filterIndex == 0 && widget.onGoToHomeBuy != null) ...[
                      const SizedBox(height: 20),
                      SizedBox(
                        width: double.infinity,
                        height: 54,
                        child: ElevatedButton(
                          onPressed: () {
                            HapticFeedback.lightImpact();
                            widget.onGoToHomeBuy!();
                          },
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppTheme.primary,
                            foregroundColor: Colors.white,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(20),
                            ),
                          ),
                          child: const Text(
                            'Acheter des tickets',
                            style: TextStyle(
                              fontSize: 16.5,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              )
            else
              for (final ticket in displayed)
                Padding(
                  padding: const EdgeInsets.only(bottom: 14),
                  child: IosBounceTap(
                    child: IvoryVoucherCard(
                      ticket: ticket,
                      canvasBg: c.bg,
                      onOpen: () => showTicketVisualModal(
                        context: context,
                        ticket: ticket,
                        ticketService: widget.ticketService,
                        authService: widget.authService,
                        onOpenTransfer: ticket.isValid
                            ? () => showTransferTicketDialog(
                                  context: context,
                                  ticketService: widget.ticketService,
                                  initialTicket: ticket,
                                )
                            : null,
                      ),
                      onTransfer: ticket.isValid
                          ? () => showTransferTicketDialog(
                                context: context,
                                ticketService: widget.ticketService,
                                initialTicket: ticket,
                              )
                          : null,
                    ),
                  ),
                ),
          ],
        ),
      ),
    );
  }
}

class _FilterTabBtn extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;
  const _FilterTabBtn({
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
          curve: Curves.easeOutCubic,
          height: 44,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? AppTheme.primary : Colors.transparent,
            borderRadius: BorderRadius.circular(13),
          ),
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w700,
              color: active ? Colors.white : c.fgSecondary,
            ),
          ),
        ),
      ),
    );
  }
}
