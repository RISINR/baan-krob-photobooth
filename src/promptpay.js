function tlv(tag, value) {
  const valStr = String(value ?? '');
  const lenStr = String(valStr.length).padStart(2, '0');
  return `${tag}${lenStr}${valStr}`;
}

function normalizePromptPayId(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (!digits) {
    return { valid: false, error: 'กรุณาระบุเบอร์มือถือ 10 หลัก หรือเลขบัตรประชาชน 13 หลัก' };
  }
  if (/^0\d{9}$/.test(digits)) {
    return {
      valid: true,
      kind: 'mobile',
      tag: '01',
      formatted: `0066${digits.slice(1)}`,
      display: `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`,
    };
  }
  if (/^66\d{9}$/.test(digits)) {
    return {
      valid: true,
      kind: 'mobile',
      tag: '01',
      formatted: `00${digits}`,
      display: `0${digits.slice(2, 4)}-${digits.slice(4, 7)}-${digits.slice(7)}`,
    };
  }
  if (/^0066\d{9}$/.test(digits)) {
    return {
      valid: true,
      kind: 'mobile',
      tag: '01',
      formatted: digits,
      display: `0${digits.slice(4, 6)}-${digits.slice(6, 9)}-${digits.slice(9)}`,
    };
  }
  if (/^\d{13}$/.test(digits)) {
    return {
      valid: true,
      kind: 'tax',
      tag: '02',
      formatted: digits,
      display: `${digits[0]}-${digits.slice(1, 5)}-${digits.slice(5, 10)}-${digits.slice(10, 12)}-${digits[12]}`,
    };
  }
  if (/^\d{15}$/.test(digits)) {
    return {
      valid: true,
      kind: 'ewallet',
      tag: '03',
      formatted: digits,
      display: digits,
    };
  }
  return { valid: false, error: 'รหัส PromptPay ต้องเป็นเบอร์มือถือ 10 หลัก, เลขบัตร 13 หลัก หรือ e-Wallet 15 หลัก' };
}

function crc16Ccitt(input) {
  let crc = 0xffff;
  const str = String(input || '');
  for (let i = 0; i < str.length; i += 1) {
    crc ^= str.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function buildPromptPayPayload({ id, amount = 0 } = {}) {
  const norm = normalizePromptPayId(id);
  if (!norm.valid) throw new Error(norm.error);
  const numAmount = Number(amount);
  const hasAmount = Number.isFinite(numAmount) && numAmount > 0;
  const poiMethod = hasAmount ? '12' : '11';
  const merchantInfo = tlv('00', 'A000000677010111') + tlv(norm.tag, norm.formatted);
  const chunks = [
    tlv('00', '01'),
    tlv('01', poiMethod),
    tlv('29', merchantInfo),
    tlv('53', '764'),
  ];
  if (hasAmount) chunks.push(tlv('54', numAmount.toFixed(2)));
  chunks.push(tlv('58', 'TH'));
  const base = `${chunks.join('')}6304`;
  return `${base}${crc16Ccitt(base)}`;
}

module.exports = { normalizePromptPayId, crc16Ccitt, buildPromptPayPayload };
