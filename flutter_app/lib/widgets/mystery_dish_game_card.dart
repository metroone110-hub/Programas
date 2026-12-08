import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../services/canteen_service.dart';
import '../theme/app_theme.dart';

/// Seasonal Mystery Dish Voting Card matching `MysteryDishGameCard.tsx`
class MysteryDishGameCard extends StatefulWidget {
  final CanteenService canteenService;

  const MysteryDishGameCard({super.key, required this.canteenService});

  @override
  State<MysteryDishGameCard> createState() => _MysteryDishGameCardState();
}

class _MysteryDishGameCardState extends State<MysteryDishGameCard> {
  int? _submittingSlot;
  String? _error;

  static const _cardNums = ['01', '02', '03'];

  Future<void> _handleVote(int slotIdx) async {
    if (_submittingSlot != null) return;
    HapticFeedback.mediumImpact();
    setState(() {
      _submittingSlot = slotIdx;
      _error = null;
    });
    final res = await widget.canteenService.castMysteryVote(slotIdx);
    if (!mounted) return;
    setState(() => _submittingSlot = null);
    if (res['success'] == true) {
      HapticFeedback.heavyImpact();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('Carte ${_cardNums[slotIdx]} choisie pour cette saison.'),
          backgroundColor: AppTheme.success,
        ),
      );
    } else {
      setState(() => _error = (res['error'] ?? 'Impossible d’enregistrer votre choix.').toString());
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    final season = widget.canteenService.mysterySeason;
    if (season == null || season.status == 'archived') {
      return const SizedBox.shrink();
    }

    final myVote = widget.canteenService.myMysteryVoteSlot;
    final isRevealed = season.status == 'revealed' && season.revealedCards.length == 3;
    final hasVoted = myVote != null;
    final maxVotes = isRevealed
        ? season.revealedCards.map((e) => e.votes).fold<int>(0, (a, b) => a > b ? a : b)
        : 0;

    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: IosCard(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Édition saisonnière · ${season.seasonLabel} · ${season.mealType == 'dejeuner' ? 'Midi' : 'Soir'}',
                        style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: c.fgSecondary),
                      ),
                      const SizedBox(height: 3),
                      Text(
                        isRevealed
                            ? 'Les 3 plats mystères dévoilés'
                            : 'Choisissez 1 carte mystère pour décider du plat',
                        style: TextStyle(
                          fontSize: 19.5,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.3,
                          color: c.fg,
                          height: 1.18,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Text(
                  isRevealed
                      ? 'Saison révélée'
                      : hasVoted
                          ? 'Choix enregistré'
                          : '1 participation / saison',
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: AppTheme.primary,
                  ),
                ),
              ],
            ),

            const SizedBox(height: 14),

            Row(
              children: List.generate(3, (slotIdx) {
                final revealed = isRevealed
                    ? (season.revealedCards
                            .where((e) => e.slotIndex == slotIdx)
                            .firstOrNull ??
                        season.revealedCards[slotIdx])
                    : null;
                final isMyPick = hasVoted && myVote == slotIdx;
                final isWinner = isRevealed &&
                    revealed != null &&
                    (revealed.dishName == season.winningDishName ||
                        (maxVotes > 0 && revealed.votes == maxVotes));

                if (isRevealed && revealed != null) {
                  return Expanded(
                    child: Padding(
                      padding: EdgeInsets.only(right: slotIdx < 2 ? 10 : 0),
                      child: Container(
                        constraints: const BoxConstraints(minHeight: 142),
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: isWinner
                              ? (c.isDark ? const Color(0xFF242429) : const Color(0xFF181715))
                              : c.grouped,
                          borderRadius: BorderRadius.circular(18),
                          border: Border.all(
                            color: isWinner
                                ? (c.isDark ? AppTheme.primary : const Color(0xFF181715))
                                : c.border,
                          ),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text(
                                  'Carte ${_cardNums[slotIdx]}',
                                  style: TextStyle(
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w700,
                                    color: isWinner ? const Color(0xFFF97316) : c.fgSecondary,
                                  ),
                                ),
                                if (isWinner)
                                  const Icon(Icons.emoji_events_rounded, size: 14, color: Color(0xFFF97316)),
                              ],
                            ),
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 8),
                              child: Text(
                                revealed.dishName,
                                maxLines: 3,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 13.5,
                                  fontWeight: FontWeight.w800,
                                  color: isWinner ? Colors.white : c.fg,
                                  height: 1.2,
                                ),
                              ),
                            ),
                            Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Divider(
                                  height: 10,
                                  color: (isWinner ? Colors.white : c.fg).withValues(alpha: 0.12),
                                ),
                                Text(
                                  '${revealed.percent}% · ${revealed.votes} voix',
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.w800,
                                    color: isWinner ? Colors.white : c.fg,
                                  ),
                                ),
                                if (isWinner)
                                  const Text(
                                    'Plat retenu',
                                    style: TextStyle(
                                      fontSize: 10.5,
                                      fontWeight: FontWeight.w600,
                                      color: Color(0xFF34D399),
                                    ),
                                  )
                                else if (isMyPick)
                                  const Text(
                                    'Votre choix',
                                    style: TextStyle(
                                      fontSize: 10.5,
                                      fontWeight: FontWeight.w600,
                                      color: AppTheme.primary,
                                    ),
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  );
                }

                final disabled = hasVoted || _submittingSlot != null;
                return Expanded(
                  child: Padding(
                    padding: EdgeInsets.only(right: slotIdx < 2 ? 10 : 0),
                    child: GestureDetector(
                      onTap: disabled ? null : () => _handleVote(slotIdx),
                      child: Opacity(
                        opacity: hasVoted && !isMyPick ? 0.55 : 1.0,
                        child: Container(
                          constraints: const BoxConstraints(minHeight: 138),
                          padding: const EdgeInsets.all(13),
                          decoration: BoxDecoration(
                            color: isMyPick
                                ? const Color(0xFFD94E0C)
                                : hasVoted
                                    ? c.grouped
                                    : (c.isDark ? const Color(0xFF232327) : const Color(0xFF181715)),
                            borderRadius: BorderRadius.circular(18),
                            border: Border.all(
                              color: isMyPick
                                  ? const Color(0xFFD94E0C)
                                  : hasVoted
                                      ? c.border
                                      : (c.isDark ? Colors.white.withValues(alpha: 0.15) : const Color(0xFF181715)),
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Row(
                                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                children: [
                                  Text(
                                    _cardNums[slotIdx],
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w700,
                                      color: isMyPick
                                          ? Colors.white.withValues(alpha: 0.9)
                                          : hasVoted
                                              ? c.fgSecondary
                                              : Colors.white.withValues(alpha: 0.6),
                                    ),
                                  ),
                                  Icon(
                                    isMyPick ? Icons.check_rounded : Icons.lock_outline_rounded,
                                    size: 14,
                                    color: isMyPick
                                        ? Colors.white
                                        : hasVoted
                                            ? c.fgSecondary
                                            : Colors.white.withValues(alpha: 0.55),
                                  ),
                                ],
                              ),
                              Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    _submittingSlot == slotIdx
                                        ? 'Validation...'
                                        : isMyPick
                                            ? 'Carte choisie'
                                            : 'Plat caché',
                                    style: TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w800,
                                      color: hasVoted && !isMyPick ? c.fg : Colors.white,
                                      height: 1.15,
                                    ),
                                  ),
                                  const SizedBox(height: 3),
                                  Text(
                                    isMyPick ? 'Vote enregistré' : 'Touchez pour voter',
                                    style: TextStyle(
                                      fontSize: 10.5,
                                      color: isMyPick
                                          ? Colors.white.withValues(alpha: 0.85)
                                          : hasVoted
                                              ? c.fgSecondary
                                              : Colors.white.withValues(alpha: 0.58),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                );
              }),
            ),

            if (_error != null) ...[
              const SizedBox(height: 10),
              Text(
                _error!,
                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.danger),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
