import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/ticket_service.dart';
import '../theme/app_theme.dart';

class SupportMessage {
  final String text;
  final bool isUser;
  final String time;

  const SupportMessage({
    required this.text,
    required this.isUser,
    required this.time,
  });
}

class SupportScreen extends StatefulWidget {
  final TicketService ticketService;
  final List<Dish> dishes;

  const SupportScreen({
    super.key,
    required this.ticketService,
    required this.dishes,
  });

  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen> {
  final _messageController = TextEditingController();
  final _scrollController = ScrollController();
  bool _isSending = false;

  final List<SupportMessage> _messages = const [
    SupportMessage(
      text:
          'Bonjour cher(e) étudiant(e) ! 👋 Je suis M. Kouassi, conseiller du Service Restauration du CROU Korhogo (UPGC).\n\n'
          'Je peux vous informer en direct sur le menu du jour, vos tickets à 200 FCFA, les paiements Mobile Money ou les horaires du réfectoire.',
      isUser: false,
      time: 'Direct',
    ),
  ].toList();

  @override
  void dispose() {
    _messageController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  Future<void> _sendMessage([String? predefinedText]) async {
    final text = (predefinedText ?? _messageController.text).trim();
    if (text.isEmpty || _isSending) return;

    final now = TimeOfDay.now().format(context);
    final history = _messages
        .skip(1)
        .map((m) => {'role': m.isUser ? 'user' : 'model', 'text': m.text})
        .toList();

    setState(() {
      _messages.add(SupportMessage(text: text, isUser: true, time: now));
      _isSending = true;
    });
    _messageController.clear();
    _scrollToBottom();

    String reply = '';
    try {
      final res = await widget.ticketService.sendSupportChat(text, history);
      reply = (res['text'] ?? '').toString().trim();
    } catch (_) {}

    if (reply.isEmpty) {
      reply = _offlineFallback(text);
    }

    if (!mounted) return;
    setState(() {
      _isSending = false;
      _messages.add(
        SupportMessage(
          text: reply,
          isUser: false,
          time: TimeOfDay.now().format(context),
        ),
      );
    });
    _scrollToBottom();
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollController.hasClients) {
        _scrollController.animateTo(
          _scrollController.position.maxScrollExtent,
          duration: const Duration(milliseconds: 250),
          curve: Curves.easeOut,
        );
      }
    });
  }

  String _offlineFallback(String prompt) {
    final p = prompt.toLowerCase();
    if (p.contains('menu') || p.contains('plat') || p.contains('manger')) {
      if (widget.dishes.isEmpty) {
        return 'Le déjeuner est servi de 11h30 à 14h30 et le dîner de 18h30 à 21h00. Consultez l’onglet Menu pour voir les plats publiés aujourd’hui.';
      }
      final list = widget.dishes.map((d) => '• ${d.name} (${d.mealType == "diner" ? "Soir" : "Midi"})').join('\n');
      return 'Voici les plats du jour :\n\n$list';
    }
    if (p.contains('prix') || p.contains('tarif') || p.contains('combien')) {
      return 'Le ticket subventionné est à 200 FCFA net reversés au CROU (207 FCFA frais passerelle inclus pour 1 ticket via Wave/Orange/MTN/Moov).';
    }
    if (p.contains('horaire') || p.contains('heure')) {
      return 'Déjeuner : 11h30 à 14h30 • Dîner : 18h30 à 21h00 au Resto U 1 CROU-K.';
    }
    return 'Je suis joignable pour toute question sur le réfectoire UPGC, vos tickets à 200 FCFA ou le badge NFC.';
  }

  @override
  Widget build(BuildContext context) {
    final c = context.pColors;
    return Scaffold(
      backgroundColor: c.bg,
      appBar: AppBar(
        backgroundColor: c.surface,
        foregroundColor: c.fg,
        title: Row(
          children: [
            Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(
                color: AppTheme.primary,
                borderRadius: BorderRadius.circular(11),
              ),
              child: const Icon(Icons.support_agent, color: Colors.white, size: 20),
            ),
            const SizedBox(width: 10),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'M. Kouassi · Conseiller CROU',
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800, color: c.fg),
                ),
                const Text('Service Restauration UPGC', style: TextStyle(fontSize: 10.5, color: AppTheme.success)),
              ],
            ),
          ],
        ),
      ),
      body: Column(
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            child: Row(
              children: [
                _buildChip(context, 'Menu du jour', 'Qu’y a-t-il au menu aujourd’hui ?'),
                _buildChip(context, 'Prix du ticket', 'Quel est le prix officiel du ticket repas ?'),
                _buildChip(context, 'Horaires réfectoire', 'Quels sont les horaires d’ouverture ?'),
                _buildChip(context, 'Badge NFC', 'Comment fonctionne le passage au tourniquet NFC ?'),
              ],
            ),
          ),
          Divider(height: 1, color: c.border),
          Expanded(
            child: ListView.builder(
              controller: _scrollController,
              padding: const EdgeInsets.all(16),
              itemCount: _messages.length + (_isSending ? 1 : 0),
              itemBuilder: (ctx, i) {
                if (i == _messages.length) {
                  return Align(
                    alignment: Alignment.centerLeft,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Text(
                        'M. Kouassi rédige une réponse...',
                        style: TextStyle(fontSize: 12, color: c.fgSecondary),
                      ),
                    ),
                  );
                }
                final m = _messages[i];
                return Align(
                  alignment: m.isUser ? Alignment.centerRight : Alignment.centerLeft,
                  child: Container(
                    margin: const EdgeInsets.only(bottom: 12),
                    constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.8),
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: m.isUser ? AppTheme.primary : c.surface,
                      borderRadius: BorderRadius.only(
                        topLeft: const Radius.circular(18),
                        topRight: const Radius.circular(18),
                        bottomLeft: Radius.circular(m.isUser ? 18 : 5),
                        bottomRight: Radius.circular(m.isUser ? 5 : 18),
                      ),
                      border: m.isUser ? null : Border.all(color: c.border),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (!m.isUser)
                          const Padding(
                            padding: EdgeInsets.only(bottom: 4),
                            child: Text(
                              'M. Kouassi (CROU-K)',
                              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: AppTheme.primary),
                            ),
                          ),
                        Text(
                          m.text,
                          style: TextStyle(
                            fontSize: 13.5,
                            color: m.isUser ? Colors.white : c.fg,
                            height: 1.42,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Align(
                          alignment: Alignment.bottomRight,
                          child: Text(
                            m.time,
                            style: TextStyle(
                              fontSize: 10,
                              color: m.isUser ? Colors.white70 : c.fgSecondary,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
          SafeArea(
            top: false,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: c.surface,
                border: Border(top: BorderSide(color: c.border)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _messageController,
                      decoration: const InputDecoration(
                        hintText: 'Écrivez votre message à M. Kouassi...',
                        contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                      ),
                      onSubmitted: (_) => _sendMessage(),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Container(
                    decoration: const BoxDecoration(
                      color: AppTheme.primary,
                      shape: BoxShape.circle,
                    ),
                    child: IconButton(
                      onPressed: _isSending ? null : () => _sendMessage(),
                      icon: const Icon(Icons.send_rounded, color: Colors.white, size: 20),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildChip(BuildContext context, String label, String message) {
    final c = context.pColors;
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: ActionChip(
        label: Text(label, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: c.fg)),
        backgroundColor: c.surface,
        side: BorderSide(color: c.border),
        onPressed: () => _sendMessage(message),
      ),
    );
  }
}
