import { ConfigService } from '@nestjs/config';
import { EximApiService, mapExim } from './exim-api.service';
const iban = 'UA' + '1'.repeat(27);
const doc = {
  bankDocUniqId: 42,
  balanceDate: '21.12.2026',
  operationTypeId: 0,
  amount: 12345,
  currencyId: 980,
  ibanDb: iban,
  ibanCr: 'other',
  bankDb: 123456,
};
it('maps kopecks and both directions', () => {
  expect(mapExim(doc, 'EXIMBANK')).toMatchObject({
    suma: 123.45,
    suma_uah: 123.45,
    dk: '2',
    firma_iban: iban,
    firma_mfo: '123456',
    doc_date: '2026-12-21T00:00:00',
  });
  expect(mapExim({ ...doc, operationTypeId: 1, currencyId: 840 }, 'EXIMBANK')).toMatchObject({
    dk: '1',
    firma_iban: 'other',
    ur_iban: iban,
    valut_idnt: 'USD',
    suma_uah: null,
  });
});
afterEach(() => {
  jest.restoreAllMocks();
});
it('reads subsequent pages, accepts omitted last cursor and deduplicates IDs', async () => {
  const api = new EximApiService(
    new ConfigService({ EXIM_API_URL: 'https://api.eximb.com:8443', EXIM_SECRET_KEY: 'test' }),
  );
  const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected request'));
  for (const result of [
    { access_token: 'test' },
    ...[
      [{ accountNo: iban }],
      { documents: [doc], allDocumentCount: 3, nextPageId: 1 },
      { documents: [doc, { ...doc, bankDocUniqId: 43 }], allDocumentCount: 3 },
    ].map((respData) => ({ fullResult: 0, respData })),
  ])
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(result)));
  const rows = await api.getTransactionsForSync('2026-12-21', '2026-12-22');
  expect(rows.map((row) => row.bank_trans_id)).toEqual(['42', '43']);
  expect(JSON.parse(String(fetchMock.mock.calls[3][1]?.body)).reqParams.pageId).toBe(1);
});
