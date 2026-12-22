import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import { clipText } from '../fuel-sync/fuel-sync.mapper';
import { isYmd } from '../fuel-sync/fuel-sync.utils';
import { AddBankVParams } from '../privat/privat-bank.mapper';

type DocumentRow = Record<string, unknown> & {
  bankDocUniqId: number;
  balanceDate: string;
  amount: number;
  currencyId: number;
  operationTypeId: number;
};
type Page = { nextPageId?: number | null; documents: DocumentRow[] | null; allDocumentCount: number };
const currencies: Record<number, string> = {
  980: 'UAH',
  840: 'USD',
  978: 'EUR',
  985: 'PLN',
  826: 'GBP',
  756: 'CHF',
  203: 'CZK',
  124: 'CAD',
};
const date = (s: string) => s.split('-').reverse().join('.');

export function mapExim(d: DocumentRow, bank: string): AddBankVParams {
  const credit = d.operationTypeId === 1;
  const day = d.balanceDate.split('.').reverse().join('-');
  const currency = currencies[d.currencyId];
  if (
    !currency ||
    !isYmd(day) ||
    ![0, 1].includes(d.operationTypeId) ||
    !Number.isSafeInteger(d.bankDocUniqId) ||
    !Number.isSafeInteger(d.amount) ||
    d.amount < 0
  )
    throw Error('Некоректні дані документа або непідтримувана валюта EXIM');
  const party = (side: string) => ({
    iban: clipText(d['iban' + side], 50),
    name: clipText(d['name' + side], 200),
    code: clipText(d['identifycode' + side], 20),
    mfo: clipText(d['bank' + side], 10),
    bank: clipText(d['bank' + side + 'Name'], 100),
  });
  const me = party(credit ? 'Cr' : 'Db'),
    other = party(credit ? 'Db' : 'Cr');
  if (!me.iban) throw Error('EXIM: відсутній IBAN компанії');
  const amount = d.amount / 100;
  return {
    bank_idnt: bank,
    bank_trans_id: String(d.bankDocUniqId),
    dk: credit ? '1' : '2',
    doc_date: day + 'T00:00:00',
    doc_number: clipText(d.documentNo, 50),
    firma_edrpou: me.code,
    firma_iban: me.iban,
    firma_mfo: me.mfo,
    firma_name: me.name,
    prizn: clipText(d.platpurpose, 1000),
    suma: amount,
    suma_uah: currency === 'UAH' ? amount : null,
    ur_bank_city: null,
    ur_bank_name: other.bank,
    ur_edrpou: other.code,
    ur_iban: other.iban,
    ur_mfo: other.mfo,
    ur_name: other.name,
    valut_idnt: currency,
  };
}

@Injectable()
export class EximApiService {
  readonly bankId: string;
  constructor(private readonly cfg: ConfigService) {
    this.bankId = (cfg.get<string>('EXIM_BANK_IDNT') || 'EXIMBANK').trim().toUpperCase();
  }
  isConfigured() {
    return (
      /^[A-Z0-9_]{1,20}$/.test(this.bankId) &&
      this.bankId !== 'PRIVATBANK' &&
      ['API_URL', 'LOGIN', 'PASSWORD', 'SECRET_KEY'].every((k) => !!this.cfg.get('EXIM_' + k))
    );
  }
  async getTransactionsForSync(from: string, to: string) {
    const base = new URL(this.cfg.getOrThrow<string>('EXIM_API_URL'));
    if (base.protocol !== 'https:' || base.hostname !== 'api.eximb.com')
      throw Error('Невірна адреса API EXIM');
    let token = '';
    const post = async (payload: object, login = false) => {
      const body = JSON.stringify(payload);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (!login) {
        headers.Authorization = 'Bearer ' + token;
        headers['hmac-signature'] = createHmac('sha256', this.cfg.getOrThrow<string>('EXIM_SECRET_KEY'))
          .update(body)
          .digest('base64');
      }
      const res = await fetch(new URL(login ? '/v2/auth/login' : '/v2/partner/process', base), {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw Error('EXIM HTTP ' + res.status);
      return res.json();
    };
    const authenticate = async () => {
      const auth = await post(
        { user: this.cfg.get('EXIM_LOGIN'), password: this.cfg.get('EXIM_PASSWORD') },
        true,
      );
      if (!auth.access_token) throw Error('EXIM: немає токена доступу');
      token = auth.access_token;
    };
    await authenticate();
    const request = async <T>(apiMethod: string, apiReqType: string, reqParams: object): Promise<T> => {
      const payload = { apiMethod, apiReqType, reqParams, reqExtID: randomUUID() };
      const result = await post(payload).catch(async (err) => {
        if (err.message !== 'EXIM HTTP 401') throw err;
        await authenticate();
        return post(payload);
      });
      if (result.fullResult !== 0 || !('respData' in result)) throw Error('EXIM: помилка ' + apiReqType);
      return result.respData;
    };
    const info = await request<{ accountNo: string }[]>('ACCOUNT', 'InfoCommon', { accountStan: 1 });
    const own = new Set(info?.map((a) => a.accountNo));
    if (!own.size || [...own].some((v) => !/^UA\d{27}$/.test(v)))
      throw Error('EXIM: перевірте список рахунків');
    const accounts = [...own].map((iban) => ({ iban }));
    const rows = new Map<string, AddBankVParams>();
    let received = 0;
    let pageId: number | null = 0;
    do {
      const page: Page = await request<Page>('DOCUMENT', 'AccountStatement', {
        accounts,
        dateFrom: date(from),
        dateTill: date(to),
        pageId,
        limitRowCount: 100,
        isShortInfo: 0,
      });
      if (!page && pageId === 0) return [];
      if (!page || (!Array.isArray(page.documents) && page.allDocumentCount !== 0))
        throw Error('EXIM: неповна виписка');
      received += page.documents?.length ?? 0;
      if (page.nextPageId == null && received !== page.allDocumentCount)
        throw Error('EXIM: неповна виписка');
      for (const d of page.documents ?? []) {
        const row = mapExim(d, this.bankId);
        if (
          !own.has(row.firma_iban!) ||
          row.doc_date.slice(0, 10) < from ||
          row.doc_date.slice(0, 10) > to
        )
          throw Error('EXIM: рахунок або дата поза запитом');
        // Для переказу між власними рахунками зберігаємо обидві сторони.
        if (own.has(row.ur_iban!)) row.bank_trans_id += '_' + row.dk;
        rows.set(row.bank_trans_id, row);
      }
      if (page.nextPageId != null && (!Number.isInteger(page.nextPageId) || page.nextPageId <= pageId))
        throw Error('EXIM: некоректна наступна сторінка');
      pageId = page.nextPageId ?? null;
    } while (pageId !== null);
    return [...rows.values()];
  }
}
