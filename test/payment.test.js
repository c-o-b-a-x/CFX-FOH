import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPaymentEmbed } from '../src/messages.js';

test('payment embed shows the CashApp tag and link', () => {
  const embed = buildPaymentEmbed({ color: 0, cashappTag: '$CFXFOH' }).toJSON();
  const field = embed.fields[0];

  assert.equal(embed.title, '💳 Payment Methods');
  assert.match(embed.description, /ticket number/i);
  assert.equal(field.name, 'CashApp');
  assert.match(field.value, /\$CFXFOH/);
  assert.match(field.value, /https:\/\/cash\.app\/\$CFXFOH/);
});

test('payment embed explains when CashApp is not configured', () => {
  const embed = buildPaymentEmbed({ color: 0, cashappTag: '' }).toJSON();

  assert.match(embed.fields[0].value, /No CashApp account is configured/i);
});
