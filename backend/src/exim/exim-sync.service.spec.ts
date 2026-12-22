import { EximController, EximSyncService } from './exim-sync.service';
import { EximApiService, mapExim } from './exim-api.service';
import { makeSessionToken } from '../auth/session';

it('returns credit and debit for display without invoking Oracle sync', async () => {
  const raw = { bankDocUniqId: 17, balanceDate: '21.12.2026', amount: 111, currencyId: 980,
    ibanDb: 'payer', ibanCr: 'recipient', operationTypeId: 0 };
  const read = jest.fn().mockResolvedValue([
    mapExim(raw, 'EXIMBANK'),
    mapExim({ ...raw, bankDocUniqId: 18, operationTypeId: 1 }, 'EXIMBANK'),
  ]);
  const controller = new EximController({} as EximSyncService, { getTransactionsForSync: read } as unknown as EximApiService);
  const date = '2026-12-21';
  await expect(controller.transactions(makeSessionToken('GUEST'), date, date)).rejects.toMatchObject({ status: 403 });
  const auth = makeSessionToken('SUPER_ADMIN');
  await expect(controller.transactions(auth, date, '2026-12-20')).rejects.toMatchObject({ status: 400 });
  expect(read).not.toHaveBeenCalled();
  const result = await controller.transactions(auth, date, date);
  expect(result.items).toMatchObject([
    { id: '17', account: 'payer', amount_signed: -1.11, direction: 'debit', date },
    { id: '18', account: 'recipient', amount_signed: 1.11, direction: 'credit', date },
  ]);
});
