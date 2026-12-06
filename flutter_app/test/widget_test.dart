import 'package:flutter_test/flutter_test.dart';
import 'package:programas/models/models.dart';
import 'package:programas/services/pin_crypto.dart';
import 'package:programas/services/ticket_service.dart';

void main() {
  test('Calcul des frais DexPay retourne le montant attendu', () {
    expect(TicketService.computeDexPayAmountFcfa(1), greaterThanOrEqualTo(206));
    expect(TicketService.computeDexPayAmountFcfa(5), greaterThanOrEqualTo(1030));
  });

  test('Hachage PBKDF2 PIN est deterministe et hexadecimal 64 chars', () async {
    const salt = '00112233445566778899aabbccddeeff';
    final hashA = await CryptoHelper.hashPin('1234', salt);
    final hashB = await CryptoHelper.hashPin('1234', salt);
    expect(hashA, equals(hashB));
    expect(hashA.length, equals(64));
  });

  test('Parsing UserProfile et MealTicket JSON', () {
    final profile = UserProfile.fromJson({
      'uid': 'u1',
      'matricule': 'UPGC20260001',
      'displayName': 'Koffi Yao',
      'role': 'student',
      'savedTickets': [
        {
          'id': 't1',
          'ticketNumber': 'CROUK-2026-100200',
          'dishName': 'Riz Gras Poulet',
          'mealType': 'dejeuner',
          'price': 200,
          'date': '05/12/2026',
          'status': 'valid',
          'qrCodeData': 'CROUK-2026-100200',
        }
      ],
    });
    expect(profile.matricule, equals('UPGC20260001'));
    expect(profile.savedTickets.length, equals(1));
    expect(profile.savedTickets.first.isValid, isTrue);
  });
}
