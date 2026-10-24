import { describe, expect, it } from 'vitest';
import { decimalText, KG_PLACES, RUPEE_PLACES } from '../src/masters/decimal';
import { rupees } from '../src/masters/kit';

describe('Money and weights — exact decimals on the screens', () => {
  it('Money — the form reads rupees as text: ₹300000.10, ₹300000.15, ₹0.01, ₹99999999.99; a third decimal is refused', () => {
    expect(decimalText('300000.10', RUPEE_PLACES)).toBe('300000.10');
    expect(decimalText('300000.15', RUPEE_PLACES)).toBe('300000.15');
    expect(decimalText('0.01', RUPEE_PLACES)).toBe('0.01');
    expect(decimalText('99999999.99', RUPEE_PLACES)).toBe('99999999.99');
    expect(decimalText('₹3,00,000.5', RUPEE_PLACES)).toBe('300000.50');
    expect(decimalText('300000.105', RUPEE_PLACES)).toBe('bad');
    expect(decimalText('', RUPEE_PLACES)).toBeNull();
  });

  it('Money — amounts are shown with Indian grouping from the exact text', () => {
    expect(rupees('300000.10')).toBe('₹3,00,000.10');
    expect(rupees('300000.00')).toBe('₹3,00,000');
    expect(rupees('99999999.99')).toBe('₹9,99,99,999.99');
    expect(rupees('0.01')).toBe('₹0.01');
    expect(rupees(null)).toBe('—');
  });

  it('Weights — kilograms keep 3 decimals: 15.413 kg, 0.001 kg', () => {
    expect(decimalText('15.413', KG_PLACES)).toBe('15.413');
    expect(decimalText('0.001', KG_PLACES)).toBe('0.001');
    expect(decimalText('15.4135', KG_PLACES)).toBe('bad');
  });
});
