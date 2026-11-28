import 'package:flutter_test/flutter_test.dart';
import 'package:syncourse/models.dart';

/// The plan rules live on the server; the app only renders its answer. These
/// checks guard the parsing, because a mis-read quote would either hide a plan
/// that is for sale or offer one the server will refuse.
void main() {
  test('a blocked plan keeps its reason and no target date', () {
    final status = PlanStatus.fromJson({
      'active': {'planId': '1m', 'planName': '1 Month', 'expiresAt': '2026-12-20T11:51:06.216Z'},
      'quotes': [
        {
          'planId': '1m',
          'kind': 'blocked',
          'amountEtb': 149,
          'creditEtb': 0,
          'targetExpiry': null,
          'blockedReason': 'Your 1 Month pass is active until 20 Dec 2026.',
        },
      ],
    });

    final quote = status.quoteFor('1m')!;
    expect(quote.blocked, isTrue);
    expect(quote.upgrade, isFalse);
    expect(quote.targetExpiry, isNull);
    expect(quote.blockedReason, contains('active'));
    expect(status.active!.planName, '1 Month');
    expect(status.active!.expiresAt, isNotNull);
  });

  test('an upgrade carries the credited amount and the new end date', () {
    final status = PlanStatus.fromJson({
      'active': {'planId': '1m', 'planName': '1 Month', 'expiresAt': '2026-12-20T00:00:00.000Z'},
      'quotes': [
        {
          'planId': '3m',
          'kind': 'upgrade',
          'amountEtb': 238,
          'creditEtb': 111,
          'targetExpiry': '2027-02-26T04:55:25.755Z',
        },
      ],
    });

    final quote = status.quoteFor('3m')!;
    expect(quote.upgrade, isTrue);
    expect(quote.blocked, isFalse);
    expect(quote.amountEtb, 238);
    expect(quote.creditEtb, 111);
    expect(quote.targetExpiry!.year, 2027);
    expect(status.quoteFor('6m'), isNull);
  });

  test('a signed-out response has no active pass and no quotes', () {
    final status = PlanStatus.fromJson({'active': null, 'quotes': []});
    expect(status.active, isNull);
    expect(status.quotes, isEmpty);
    expect(status.quoteFor('1m'), isNull);
  });
}
