import { BadRequestException, Query, BadGatewayException } from '@nestjs/common';
import { isYmd } from '../fuel-sync/fuel-sync.utils';
import { PrivatTransaction, summarize } from '../privat/privat.mapper';
import { Body, Controller, ForbiddenException, Get, Headers, Injectable, Post } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { isGuestRole, roleFromToken } from '../auth/session';
import { SyncConfigService } from '../config/sync-config.service';
import { OracleService } from '../oracle/oracle.service';
import { BankRepository } from '../privat/bank.repository';
import { AddBankVParams } from '../privat/privat-bank.mapper';
import { BankSyncService } from '../privat/privat-sync.service';
import { EximApiService } from './exim-api.service';

@Injectable()
export class EximSyncService extends BankSyncService<AddBankVParams> {
  constructor(
    api: EximApiService,
    oracle: OracleService,
    repo: BankRepository,
    config: SyncConfigService,
    registry: SchedulerRegistry,
  ) {
    super(
      api,
      'exim',
      api.bankId,
      () => true,
      (row) => row,
      oracle,
      repo,
      config,
      registry,
    );
  }
}
@Controller('api/exim')
export class EximController {
  constructor(
    private readonly sync: EximSyncService,
    private readonly api: EximApiService,
  ) {}
  @Get('transactions')
  async transactions(
    @Headers('authorization') auth: string,
    @Query('startDate') from: string,
    @Query('endDate') to: string,
  ) {
    this.check(auth);
    if (
      typeof from !== 'string' ||
      typeof to !== 'string' ||
      !isYmd(from) ||
      !isYmd(to) ||
      from > to ||
      Date.parse(to) - Date.parse(from) > 365 * 86400000
    )
      throw new BadRequestException('Оберіть період до 366 днів');
    const rows = await this.api.getTransactionsForSync(from, to).catch(() => {
      throw new BadGatewayException('Не вдалося отримати виписку Укрексімбанку');
    });
    const items = rows.map(statementItem).sort((a, b) => b.date!.localeCompare(a.date!));
    return {
      items,
      total: items.length,
      pages: Math.ceil(items.length / 100),
      truncated: false,
      scope: 'period',
      start_date: from,
      end_date: to,
      account: null,
      fetched_at: new Date().toISOString(),
      summary: summarize(items),
    };
  }
  private check(auth?: string) {
    const role = roleFromToken(auth);
    if (!role || isGuestRole(role)) throw new ForbiddenException();
  }
  @Get('sync-status')
  status(@Headers('authorization') auth?: string) {
    this.check(auth);
    return this.sync.getStatus();
  }
  @Post('sync')
  start(
    @Headers('authorization') auth?: string,
    @Body() body?: { dryRun?: boolean; from?: string; to?: string },
  ) {
    this.check(auth);
    return this.sync.start({ dryRun: body?.dryRun === true, from: body?.from, to: body?.to });
  }
}

function statementItem(p: AddBankVParams): PrivatTransaction {
  const credit = p.dk === '1';
  const empty = { nceo: null, document: null, name: null, country_code: null };
  return {
    id: p.bank_trans_id,
    bank_row_id: p.bank_trans_id,
    ref: null,
    refn: null,
    account: p.firma_iban,
    currency: p.valut_idnt,
    amount: p.suma,
    amount_uah: p.suma_uah,
    direction: credit ? 'credit' : 'debit',
    amount_signed: credit ? p.suma : -p.suma,
    purpose: p.prizn,
    doc_number: p.doc_number,
    doc_type: null,
    date: p.doc_date.slice(0, 10),
    date_client: null,
    datetime: null,
    time: null,
    status: 'r',
    status_label: 'Проведено',
    real_flag: null,
    me: {
      code: p.firma_edrpou,
      mfo: p.firma_mfo,
      account: p.firma_iban,
      name: p.firma_name,
      bank_name: 'Укрексімбанк',
      bank_city: null,
    },
    counterparty: {
      code: p.ur_edrpou,
      mfo: p.ur_mfo,
      account: p.ur_iban,
      name: p.ur_name,
      bank_name: p.ur_bank_name,
      bank_city: p.ur_bank_city,
    },
    payment_pack_ref: null,
    technical_id: null,
    uetr: null,
    ultimate: null,
    payer_ultimate: empty,
    recipient_ultimate: empty,
    struct_code: null,
    struct_type: null,
    struct_category: null,
  };
}
