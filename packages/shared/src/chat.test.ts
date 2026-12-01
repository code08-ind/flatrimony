import { describe, expect, it } from 'vitest';
import { checkMessage, hasScamPhrase, MASK } from './chat.js';

describe('masking contact details early in a chat (FR-CHAT-03, 05)', () => {
  it.each([
    ['call me on 9876543210', 'phone'],
    ['+91 98765 43210 is my number', 'phone'],
    ['my no. +91-98765-43210', 'phone'],
    ['9 8 7 6 5 4 3 2 1 0', 'phone'],
    ['(0)98765-43210', 'phone'],
    ['call +919876543210', 'phone'],
    ['919876543210', 'phone'],
    ['098765 43210', 'phone'],
    ['98765/43210', 'phone'],
    ['98765,43210', 'phone'],
    ['98765_43210', 'phone'],
    ['०९८७६५४३२१० पर कॉल करें', 'phone'],
    ['nine eight seven six five four three two one zero', 'phone'],
    ['office 080 2345 6789', 'phone'],
    ['+91 80 2345 6789', 'phone'],
    ['pay meera@okhdfcbank', 'upi'],
    ['98765​43210', 'phone'],
    ['９８７６５４３２１０', 'phone'],
    ['0124-4567890', 'phone'],
    ['follow @flatdealsgurgaon', 'link'],
    ['insta pe @priya.flats', 'link'],
    ['ig: priya_flats', 'link'],
    ['rahul [at] gmail [dot] com', 'email'],
    ['pay meera.s@okaxis please', 'upi'],
    ['UPI: 9876543210@ybl', 'upi'],
    ['mail me at meera@example.com', 'email'],
    ['see https://example.com/flat', 'link'],
    ['www.flatdeals.in has more', 'link'],
    ['msg me on wa.me/919876543210', 'link'],
  ])('%s → masked (%s)', (text, reason) => {
    const c = checkMessage(text, { early: true });
    expect(c.masked).toBe(true);
    expect(c.body).toContain(MASK);
    expect(c.reasons).toContain(reason);
    expect(c.body).not.toMatch(/\d{5}/);
  });

  it('later messages are left as written', () => {
    const c = checkMessage('call me on 9876543210', { early: false });
    expect(c).toEqual({
      body: 'call me on 9876543210',
      masked: false,
      flagged: false,
      reasons: [],
    });
  });

  it('leaves ordinary numbers alone: rent, dates, times, flat numbers', () => {
    for (const text of [
      'Rent is 18000, deposit 36000',
      'Can we meet on 15/12 at 6:30?',
      'Flat 1203, tower B, sector 62',
      'I wake up at 7 and sleep by 11',
      'Budget ₹12,000–₹15,000',
      'Rent 9000, 12000 with bills',
      'Pin code 122002, sector 29',
      'ping me@night',
      'see you at 5pm@home',
      'Budget 75000-80000',
      'Deposit 60000 - 90000',
      'Sounds good.Me too',
      'Moving from Bangalore.In March',
    ])
      expect(checkMessage(text, { early: true })).toMatchObject({ body: text, masked: false });
  });
});

describe('scam and broker phrases (FR-CHAT-05)', () => {
  it.each([
    'Please pay the advance token to block the room',
    'Send token amount first',
    'pay to reserve the room today',
    'There are visit charges of 500',
    'Brokerage is one month rent',
    'dalali lagegi',
    'Pay on GPay before the visit',
    'Transfer the deposit first',
    'advance bhejo',
    'पहले टोकन दे दो',
    'ब्रोकरेज लगेगा',
    'ADVANCE-TOKEN needed',
    'token bhej do',
    'advance bhej do',
    '5000 paise bhejo',
    'booking ke liye 2000 lagenge',
    'gpay kar do',
    'phonepe karo',
    'paytm kardo',
    'send me money',
    'transfer 5000 to my account',
    'QR code bhejta hu scan karke pay karo',
    'comission lagega',
    'br0kerage applies',
    'bro​kerage applies',
  ])('%s → flagged', (text) => {
    expect(hasScamPhrase(text)).toBe(true);
    expect(checkMessage(text, { early: false }).flagged).toBe(true);
  });

  it('a plain question is not flagged', () => {
    expect(checkMessage('Is the room still available for Dec 1?', { early: true }).flagged).toBe(
      false,
    );
  });

  it('an honest "no brokerage" is not a broker', () => {
    for (const text of [
      'No brokerage, direct owner',
      'Zero brokerage flat',
      'without broker, I am the tenant',
      'brokerage free',
      'bina dalali',
      'कोई ब्रोकरेज नहीं',
    ])
      expect(checkMessage(text, { early: false }).flagged).toBe(false);
    expect(
      checkMessage('No brokerage but pay the advance token today', { early: false }).flagged,
    ).toBe(true);
  });

  it('a UPI ID later in a chat is flagged, not hidden', () => {
    expect(checkMessage('pay me at meera@ybl', { early: false })).toMatchObject({
      body: 'pay me at meera@ybl',
      masked: false,
      flagged: true,
    });
  });

  it('a UPI ID early is a payment ask: flagged as well as masked', () => {
    const c = checkMessage('my upi is meera@okaxis', { early: true });
    expect(c).toMatchObject({ flagged: true, masked: true });
  });

  it('an email early is masked but not a scam signal', () => {
    expect(checkMessage('meera@example.com', { early: true })).toMatchObject({
      masked: true,
      flagged: false,
      reasons: ['email'],
    });
  });

  it('never flags ordinary flat talk', () => {
    for (const text of [
      'The deposit is two months rent, paid at move-in',
      'Can I see the room on Saturday?',
      'Do you cook at home?',
      'I have a token from the society for the gym',
      'Owner wants 1 month advance rent',
      'I am not a broker, just looking for a flatmate',
    ])
      expect(checkMessage(text, { early: false }).flagged).toBe(false);
  });
});

describe('numbers written to dodge the mask', () => {
  it.each([
    'nau aath saat chhe paanch char teen do ek shunya',
    'नौ आठ सात छह पांच चार तीन दो एक शून्य',
    '9 eight 7 six 5 four 3 two 1 zero',
    'mera number nine 8 seven 6 five 4 three 2 one 0 hai',
  ])('%s → masked', (text) => {
    const c = checkMessage(text, { early: true });
    expect(c.masked).toBe(true);
    expect(c.reasons).toContain('phone');
  });

  it('leaves counting and ordinary Hinglish alone', () => {
    for (const text of [
      'ek do din mein bata dunga',
      'kar do please, teen baje milte hain',
      'two or three flatmates, one room',
      'Rooms 1 2 3 are taken',
    ])
      expect(checkMessage(text, { early: true }).masked).toBe(false);
  });

  it('a number split over messages: the part that completes it is hidden', () => {
    expect(checkMessage('43210', { early: true, previous: ['my no is 98765'] })).toMatchObject({
      body: '•••',
      masked: true,
    });
    expect(checkMessage('3210 call me', { early: true, previous: ['987', 'then 654'] }).body).toBe(
      '••• call me',
    );
    expect(checkMessage('+91 98765', { early: true, previous: [] }).masked).toBe(false);
  });

  it('does not join amounts or unrelated numbers', () => {
    for (const [prev, text] of [
      ['Rent 18000', 'Deposit 36000'],
      ['Budget 98000', '12000 for bills'],
      ['Flat 1203', 'Tower 4'],
      ['I am 27', 'moving on 15 Dec'],
    ] as const)
      expect(checkMessage(text, { early: true, previous: [prev] }).masked).toBe(false);
  });
});
