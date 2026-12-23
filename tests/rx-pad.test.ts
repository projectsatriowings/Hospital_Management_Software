import { describe, expect, it } from 'vitest';
import {
  changeLine,
  countedQuantity,
  formDefaults,
  missingFields,
  newLine,
  parseAmount,
  readDraft,
  sentence,
  toPrescriptionItem,
  type RxLine,
} from '../apps/web/src/lib/rxPad';

const product = (name: string, dosageForm: string | null = null, strength: string | null = null) => ({
  id: 'p',
  name,
  dosageForm,
  strength,
  genericName: null,
  stock: 10,
});
const line = (base: RxLine, change: Partial<RxLine>): RxLine => ({ ...base, ...change });
const MORNING_NIGHT = [true, false, false, true];

describe('Prescription pad rules', () => {
  it('writes a tablet the way doctors do and counts it', () => {
    const l = line(newLine('Paracetamol 650mg Tablet', product('Paracetamol 650mg Tablet', 'Tablet', '650mg')), {
      slots: MORNING_NIGHT, length: '5', timing: 'AFTER_FOOD',
    });
    expect(missingFields(l)).toEqual([]);
    expect(toPrescriptionItem(l)).toMatchObject({
      medicationName: 'Paracetamol 650mg Tablet', dosage: '1 tablet', route: 'ORAL',
      frequency: '1-0-1 (Morning, Night)', duration: '5 days', durationDays: 5, quantity: 10, timing: 'AFTER_FOOD',
    });
    expect(sentence(l)).toBe('Take 1 tablet, morning and night, after food, for 5 days');
  });

  it('handles halves, an evening dose and a different amount at each time', () => {
    const base = line(newLine('Metformin tablet'), { length: '1', lengthUnit: 'weeks' });
    const half = line(base, { amount: '1/2', slots: MORNING_NIGHT });
    expect(toPrescriptionItem(half)).toMatchObject({ dosage: '½ tablet', frequency: '½-0-½ (Morning, Night)', duration: '1 week', quantity: 7 });
    expect(toPrescriptionItem(line(base, { slots: [true, true, true, true] }))).toMatchObject({
      frequency: '1-1-1-1 (Morning, Afternoon, Evening, Night)', quantity: 28,
    });
    const varied = line(base, { varied: true, amounts: ['2', '', '', '1'], slots: MORNING_NIGHT });
    expect(toPrescriptionItem(varied)).toMatchObject({
      dosage: '2 tablets morning, 1 tablet night', frequency: '2-0-1 (Morning, Night)', quantity: 21,
    });
    expect(sentence(varied)).toBe('Take 2 tablets morning, 1 tablet night, for 1 week');
    expect(missingFields(line(varied, { amounts: ['2', '', '', ''] }))).toEqual(['how much']);
  });

  it('asks how much syrup, and counts bottles instead of doses', () => {
    const syrup = line(newLine('Cough Syrup 100ml', product('Cough Syrup 100ml', 'Syrup')), { slots: [true, true, false, true], length: '5' });
    expect(missingFields(syrup)).toEqual(['how much']);
    const dosed = line(syrup, { amount: '10' });
    expect(toPrescriptionItem(dosed)).toMatchObject({ dosage: '10 ml', frequency: '1-1-1 (Morning, Afternoon, Night)', quantity: 2 });
    // "250mg/5ml" is the strength, not the bottle size
    expect(countedQuantity(line(newLine('Amoxicillin Syrup 250mg/5ml'), { amount: '10', slots: MORNING_NIGHT, length: '10' }))).toBe(1);
  });

  it('covers drops, creams, injections and other timings without inventing anything', () => {
    const drops = line(newLine('Tears Eye Drops'), { amount: '2', slots: MORNING_NIGHT, length: '7' });
    expect(missingFields(drops)).toEqual(['where it is given']);
    expect(toPrescriptionItem(line(drops, { route: 'EYE' }))).toMatchObject({ dosage: '2 drops', quantity: 1, route: 'EYE' });
    expect(toPrescriptionItem(line(newLine('Clotrimazole cream'), { slots: MORNING_NIGHT, length: '7' }))).toMatchObject({ dosage: 'Thin layer', quantity: 1 });
    const insulin = line(newLine('Insulin'), { unit: 'unit', amount: '10', route: 'SC', slots: [true, false, false, false], length: '30' });
    expect(toPrescriptionItem(insulin)).toMatchObject({ dosage: '10 units', quantity: undefined });
    const typed = newLine('Dolo');
    expect(missingFields(typed)).toEqual(['type of medicine']); // never guessed
    const base = changeLine(typed, formDefaults('TABLET'));
    expect(toPrescriptionItem(line(base, { schedule: 'SOS' }))).toMatchObject({ medicationName: 'Dolo Tablet', frequency: 'SOS (When needed)', duration: 'As needed', quantity: undefined });
    expect(toPrescriptionItem(line(base, { schedule: 'STAT' }))).toMatchObject({ duration: 'One dose', quantity: 1 });
    expect(toPrescriptionItem(line(base, { schedule: 'WEEKLY', length: '1', lengthUnit: 'months' }))).toMatchObject({ frequency: 'Once a week', quantity: 5 });
    expect(toPrescriptionItem(line(base, { schedule: 'Q8H', length: '5' })).quantity).toBe(15);
    expect(missingFields(base)).toEqual(['time of day', 'how long']);
    expect(['0', '-1', 'abc', '', '1.5.2'].map(parseAmount)).toEqual([null, null, null, null, null]);
  });

  it('drops a typed quantity when the dose changes, unless it cannot be counted', () => {
    const l = line(newLine('Dolo tablet'), { slots: MORNING_NIGHT, length: '5', quantity: '6' });
    expect(changeLine(l, { note: 'x' }).quantity).toBe('6');
    expect(toPrescriptionItem(changeLine(l, { length: '10' })).quantity).toBe(20);
    expect(changeLine({ ...l, schedule: 'SOS' }, { amount: '2' }).quantity).toBe('6');
  });

  it('reads old drafts without trusting their doses, and drops unconfirmed dictated lines', () => {
    const old = readDraft([
      { medicationName: 'Azithromycin 500mg', dosage: '5 tablets', frequency: 'x', strength: '500mg' },
      { medicationName: 'Heard wrong', fromVoice: true },
    ]);
    expect(old).toHaveLength(1);
    expect(old[0]).toMatchObject({ name: 'Azithromycin 500mg', strength: '500mg', length: '' });
    expect(readDraft(JSON.parse(JSON.stringify(old)))).toEqual(JSON.parse(JSON.stringify(old)));
    expect(readDraft('junk')).toEqual([]);
  });
});
