import { Prisma } from '@shikhi/db';
import { discountFor } from './commerce.service';

const D = (v: number) => new Prisma.Decimal(v);
it('discount mirrors trg_orders_bi: percent rounded half-up, cap, never above the price', () => {
  expect(discountFor({ discountType: 'PERCENT', discountValue: D(10), maxDiscountAmount: null }, D(999)).toFixed(2)).toBe('99.90');
  expect(discountFor({ discountType: 'PERCENT', discountValue: D(33.33), maxDiscountAmount: null }, D(1000)).toFixed(2)).toBe('333.30');
  expect(discountFor({ discountType: 'PERCENT', discountValue: D(12.5), maxDiscountAmount: null }, D(10.1)).toFixed(2)).toBe('1.26');
  expect(discountFor({ discountType: 'PERCENT', discountValue: D(50), maxDiscountAmount: D(200) }, D(1000)).toFixed(2)).toBe('200.00');
  expect(discountFor({ discountType: 'FIXED', discountValue: D(1500), maxDiscountAmount: null }, D(1000)).toFixed(2)).toBe('1000.00');
});
