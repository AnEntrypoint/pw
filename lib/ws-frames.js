const TAP_PAYLOAD_LIMIT = 65536;
const WS_TEXT_OPCODE = 1;

function wsMessages(onText, wanted) {
  let head = Buffer.alloc(0);
  let body = null;
  let skip = 0;
  const readHead = () => {
    if (head.length < 2) return null;
    const masked = (head[1] & 0x80) !== 0;
    let length = head[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (head.length < 4) return null;
      length = head.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (head.length < 10) return null;
      length = Number(head.readBigUInt64BE(2));
      offset = 10;
    }
    const keyBytes = masked ? 4 : 0;
    if (head.length < offset + keyBytes) return null;
    const mask = masked ? Buffer.from(head.subarray(offset, offset + keyBytes)) : null;
    const wholeText = (head[0] & 0x80) !== 0 && (head[0] & 0x0f) === WS_TEXT_OPCODE;
    const rest = head.subarray(offset + keyBytes);
    head = Buffer.alloc(0);
    if (wholeText && length <= TAP_PAYLOAD_LIMIT && wanted()) body = { length, mask, parts: [], got: 0 };
    else skip = length;
    return rest;
  };
  const deliver = () => {
    const payload = Buffer.concat(body.parts);
    if (body.mask) for (let i = 0; i < payload.length; i++) payload[i] ^= body.mask[i & 3];
    body = null;
    onText(payload.toString('utf8'));
  };
  return (chunk) => {
    let data = chunk;
    while (data.length > 0 || (body !== null && body.got === body.length)) {
      if (body) {
        const take = Math.min(body.length - body.got, data.length);
        body.parts.push(data.subarray(0, take));
        body.got += take;
        data = data.subarray(take);
        if (body.got === body.length) deliver();
        continue;
      }
      if (skip > 0) {
        const take = Math.min(skip, data.length);
        skip -= take;
        data = data.subarray(take);
        continue;
      }
      head = Buffer.concat([head, data]);
      const rest = readHead();
      if (rest === null) return;
      data = rest;
    }
  };
}

module.exports = { wsMessages };
