import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCoupon } from '../src/coupon.mjs';

test('percent, fixed and shipping coupons', () => {
  assert.deepEqual(applyCoupon(1000, 'SAVE10'), { total: 900 });
  assert.deepEqual(applyCoupon(4000, 'HALF'), { total: 2000 });
  assert.deepEqual(applyCoupon(300, 'MINUS500'), { total: 0 });
  assert.deepEqual(applyCoupon(1500, 'FREESHIP', { shippingFee: 500 }), { total: 1000 });
});

test('unknown codes and minimums are refused', () => {
  assert.equal(applyCoupon(1000, 'NOPE').error, 'unknown code');
  assert.equal(applyCoupon(1000, undefined).error, 'unknown code');
  assert.equal(applyCoupon(1000, 'HALF').error, 'needs 3000 or more');
});
