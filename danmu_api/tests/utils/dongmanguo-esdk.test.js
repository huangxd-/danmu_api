import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import {
  DONGMANGUO_APP_ID,
  DONGMANGUO_PAYLOADS,
  deriveBootstrapCandidates,
  decodeBootstrapImage,
  parseBootstrapStego,
  esdkEncrypt,
  esdkEncryptWithCode,
  esdkDecrypt,
  dongmanguoEsdkInternals,
} from '../../utils/dongmanguo-esdk.js';

const NATIVE_VECTORS = [
  [['0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000'], '315891530526580736', 0, '3320e9ed60d622d7b85f9d4352d283334605bc14dc887bca44a9a876304afe48f9980a36c2e6447035fb28a42d8cab2a8a3c7553e0b17652036ad994a67f63b33dc2bbb05c50385c61eab114eb81c865e521ad52461adefb135cd61bb6b3ed1b2f7d6e1476b85ecad522464bfb0930b77a11898c42e46ad36619ce4c25a46e7019f3f5b491a187b4b75b8975454dd34bc2f482497e0fd3f73457107cf25a62ca28ec750c8855d9bdc052c7869ddcfeca8ea5ea575986895bea1a921326cee25c'],
  [['3a881c742789416a', '997ade9f1b84679a', '60b97b4906521e31', '859a046e3fe1b4ab'], '315891530526580736', 0, 'c85ffc71b7a3c25020046854e4715960a765c5b95e70f7ed0504f475bfa70d9ce7e940a987cd93994560027cb0121f206463a7e7b801af0b07d3cacea61aed33fd8c4705ed8ae53d63c2202b0dae302a8e166c3c320e51f16119a260d4b761bd98052ae48374af71610c96361a025dc314e6b0057199c982b355a335ac5ac28eb511cdfaf932f72ff1cd9f42ce1684e79a51274ae1b494778e4a828b8812234564d7d8890dcd772bc521e571f93962f05631e6b9e70124f7e07d90ddf048fcd3'],
  [['3a881c742789416a', '997ade9f1b84679a', '60b97b4906521e31', '859a046e3fe1b4ab'], '315891530526580736', 1797768727069, 'c2fba8073e38e424b021848526954c2c9cd9bbf28b6480809741dbfe59c168861ee253d09ae04ea3872c28436faff0e87c5efb86cdf8c6bfb688daf277ddb6dd9a36f33de681a83818e94837796e10f7833d44dea8d256e51babfc7e761e77002854eb12835fb0551ab02a9c656c28833e146ffdb22355fbb3292b05296dc16627bfdd345a73799877aa44b6c038483bb17b71e2e42f2b25ece40e252be25aa219d7a1e2f68bd3aa2fc6267405217425e2c744dbbf2ea98d4b67b90450e74f34'],
  [['0000000000000000', '0000000000000001', '0000000000000000', '0000000000000000'], '315891530526580736', 0, 'f16f2742381223532ac83a4b7189aa3bed72cefd9ac2743d107b5864044511aa82f77d2b220121dccc68e3d7d81e2a97711b511f03796cf0b3cb960f24fc7ea33f8a99c50150985caeace85f5b6472a502f97210ac500beda816cec0b6e37b5b5b8da724e2b8f3d54d236d9cd5664a87c9ca6735250e3d7f4e8b154cbc970b9c22b29736b10e60afbebbaa5f4a1a1f7166d97e8acf059542f20b6c4aa25195c5f17746c13030cf8f07917f997ae39acd80a49ddf3b03d3307bab5933b5d9b79a'],
  [['0000000000000000', '0000000000000000', '0000000000000001', '0000000000000000'], '315891530526580736', 0, 'fb3bbab622760c4461006c9a3a2501023c4c0d8b93876773ddfe1aad439cd19e4087c810a78411ed71d8d6773cca13e3f88b0db0f12bad5ef279983665ae433a921228d7e5300e97dc7cb3fab53a5d495d809e8a31f8d5eea756136b54ed38ac416084edc5bcf36e3eb60f6e2b901f8a738c3d5594cfc1926cc7511bc79e7cd9c4f6990de0ed810a41ec87ff29e043523f2f773ac6cd889c7c7757b2af0a6427075308ae23d9b568c37bb6f8fd0db7ee828d90beb9e1f3cdf021238adfb89736'],
  [['0000000000000000', '0000000000000000', '0000000000000000', '0000000000000001'], '315891530526580736', 0, '9a3533a0b3ebc9ffe4d2fa05115a2a5628fce2f887db85dd197421c2c14746eb4c081c8573b33a35f29a35c8682cef1b2740aa12492762c3c73b833c0dd197e5e627f61d54aa9d90c2c66b6291e810ed6cde15231f1ef80eb14825572dd147ed0a04060589c743c84400359c83958c37817118fd9754cb7b3894dcf8de5352b997b16f1e144b32ba7525e9b71114e237f510b0e57c5d7a1cd92535826264374cbb25709bd2308d6613ddc08ee3694ce0e5805f8164c877386d09c2be47cc2a6a'],
  [['0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000'], '1', 0, 'd34970f2ee20c8918a19dfd48dc1c91d2e0d66a2e6c7a58785d1c1becc711f6fc7a7e65777b7461f503ca38fe0eb74efca655a9f3cc1910e4f2e3bad30789ea7277679b446ca750ae994aef0617b72b9d707025b3610b903701c2387ed0a8561166242f91b886ecf1d7fa926a89cbd5060ee37b2e1d5fd47236d89c8519c390ac004597bd2516204f44cfaa3b4b45da392799dfd936988ec7a13a7ea8cacfaa58583684d24dd553a6ef52de10b9e2ca67163b5b8376aa942ae5de973817858d4'],
  [['0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000'], '315891530526580736', 2591999, '3320e9ed60d622d7b85f9d4352d283334605bc14dc887bca44a9a876304afe48f9980a36c2e6447035fb28a42d8cab2a8a3c7553e0b17652036ad994a67f63b33dc2bbb05c50385c61eab114eb81c865e521ad52461adefb135cd61bb6b3ed1b2f7d6e1476b85ecad522464bfb0930b77a11898c42e46ad36619ce4c25a46e7019f3f5b491a187b4b75b8975454dd34bc2f482497e0fd3f73457107cf25a62ca28ec750c8855d9bdc052c7869ddcfeca8ea5ea575986895bea1a921326cee25c'],
  [['0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000'], '315891530526580736', 2592000, '19f3f5b491a187b4b75b8975454dd34bc2f482497e0fd3f73457107cf25a62ca28ec750c8855d9bdc052c7869ddcfeca8ea5ea575986895bea1a921326cee25c3320e9ed60d622d7b85f9d4352d283334605bc14dc887bca44a9a876304afe48f9980a36c2e6447035fb28a42d8cab2a8a3c7553e0b17652036ad994a67f63b39b953d3f3d989a71f53cc3b586930903211feeca24d6a0600c3ceea559fee5abd4dd5ee124a0947f6a1902efec40b1c6a6df4f9189fa11d6dd8ee3aeaefafd07'],
  [['0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000'], '315891530526580736', -1, '3320e9ed60d622d7b85f9d4352d283334605bc14dc887bca44a9a876304afe48f9980a36c2e6447035fb28a42d8cab2a8a3c7553e0b17652036ad994a67f63b33dc2bbb05c50385c61eab114eb81c865e521ad52461adefb135cd61bb6b3ed1b2f7d6e1476b85ecad522464bfb0930b77a11898c42e46ad36619ce4c25a46e7019f3f5b491a187b4b75b8975454dd34bc2f482497e0fd3f73457107cf25a62ca28ec750c8855d9bdc052c7869ddcfeca8ea5ea575986895bea1a921326cee25c'],
];

test('bootstrap KDF 复现官方 native 真值向量', () => {
  for (const [payloads, appId, timeSeconds, expected] of NATIVE_VECTORS) {
    const got = Buffer.concat(deriveBootstrapCandidates(payloads, appId, timeSeconds)).toString('hex');
    assert.equal(got, expected);
  }
});

function buildStegoJpeg(config, timeSeconds) {
  const [cand] = deriveBootstrapCandidates(DONGMANGUO_PAYLOADS, DONGMANGUO_APP_ID, timeSeconds);
  const aesKey = cand.subarray(0, 32);
  const macKey = cand.subarray(32, 64);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', aesKey, iv);
  const clear = Buffer.from(JSON.stringify(config), 'utf8');
  const ct = Buffer.concat([cipher.update(clear), cipher.final()]);
  const mac = createHmac('sha256', macKey).update(Buffer.concat([iv, ct])).digest();
  const jpeg = Buffer.concat([
    Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]), Buffer.alloc(14),
    Buffer.from([0xFF, 0xD9]),
    Buffer.from([0x89, 0x50, 0x43, 0x47]),
    Buffer.from([(ct.length >>> 24) & 0xFF, (ct.length >>> 16) & 0xFF, (ct.length >>> 8) & 0xFF, ct.length & 0xFF]),
    iv, ct, mac,
  ]);
  return jpeg;
}

test('bootstrap 隐写 JPEG 解析与 AES-256-CBC 解密', () => {
  const config = { masterSecret: 'secret-master', signSecret: 'secret-sign', configVersion: 7 };
  const now = Math.floor(Date.now() / 1000);
  const image = buildStegoJpeg(config, now);
  const parsed = parseBootstrapStego(image);
  const clear = Buffer.from(JSON.stringify(config), 'utf8');
  const paddedLength = clear.length + 16 - (clear.length % 16);
  assert.equal(parsed.ct.length, paddedLength);
  assert.deepEqual(decodeBootstrapImage(image, deriveBootstrapCandidates(DONGMANGUO_PAYLOADS, DONGMANGUO_APP_ID, now)), config);
  assert.equal(decodeBootstrapImage(image, deriveBootstrapCandidates(DONGMANGUO_PAYLOADS, DONGMANGUO_APP_ID, now + 2_592_000 * 5)), null);
  assert.throws(() => parseBootstrapStego(Buffer.from([0xFF, 0xD8, 0xFF, 0xD9])), /no stego tail/);
});

test('esdk-v3 全尺寸与全密码选择器往返', () => {
  const key = randomBytes(32);
  const now = Math.floor(Date.now() / 1000);
  for (const size of [0, 1, 7, 8, 9, 100, 65535, 65536, 65537, 200000]) {
    const pt = randomBytes(size);
    const wire = esdkEncrypt(key, pt, now);
    assert.deepEqual(esdkDecrypt(key, wire), pt, `size=${size}`);
  }
  for (const sel of dongmanguoEsdkInternals.SELECTOR_ALPHABET) {
    for (const size of [0, 1, 5, 300, 70000]) {
      const pt = randomBytes(size);
      const wire = esdkEncryptWithCode(key, pt, now, Buffer.from([1, sel]));
      assert.deepEqual(esdkDecrypt(key, wire), pt, `selector=${sel} size=${size}`);
    }
  }
});

test('esdk-v3 校验完整性 MAC 与长度边界', () => {
  const key = randomBytes(32);
  const wire = esdkEncrypt(key, Buffer.from('{}'), 1700000000);
  const tampered = Buffer.from(wire);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => esdkDecrypt(key, tampered), /integrity MAC mismatch/);
  assert.throws(() => esdkDecrypt(key, Buffer.alloc(10)), /wire too short/);
});


test('esdk 密码选择器与 Python 参考实现逐字节一致（含 Blowfish）', () => {
  const vector = {
    selector: 0x75,
    key: '0714212e3b4855626f7c8996a3b0bdca',
    plaintext: '0b30557a9fc4e90e33587da2c7ec11365b80a5caef14395e83a8cdf2173c6186abd0f51a3f6489aed3f81d42678cb1d6fb20456a8fb4d9fe23486d92b7dc01264b7095badf04294e7398bde2072c51769bc0e50a2f54799ec3e80d32577ca1c6eb10355a7fa4c9ee13385d82a7ccf1163b6085aacff4193e6388add2f71c41668bb0d5fa1f44698eb3d8fd22476c91b6db00254a6f94b9de03284d7297bce1062b50759abfe4092e53789dc2e70c31567ba0c5ea0f34597ea3c8ed12375c81a6cbf0153a5f84a9cef3183d6287acd1f61b40658aafd4f91e43688db2d7fc21466b90b5daff24496e93b8dd02274c7196bbe0052a4f7499bee3082d52779cc1e60b30557a9fc4e90e33587da2c7ec11365b80a5caef14395e83a8cdf2173c6186abd0f51a3f6489aed3f81d42',
    ciphertext: '3b386f434f1500047fea8b7cc9d106385a7db81bc21df0e21f4cc9a88913196860751fbbae61c23c5146c64dbdb9fb49a9e2aa4308479cc98efaa27d85e05c054b346b5de541be5c71c2ee22b301e178dfb81bc2146c533511e00466f3b6edaabd94708716447f7f20383ae3ecab13f8f896729676d7baf96d3baca6ebc72996063508786319a499dd4870dd29a4b2fee7950810ec65323acf95d3d089b535dfc5ecf704cdf535d78b7416bbb58702347d3cb15e1cadf98f604e118fb7c49f455eec9790ba05df6d9bd6eba977700175e1542b083a30c8178e0b4ef6641621e43bdf03a4cd456a1d7a18cf70a9dcabfec6e7e0e844ab9826202f78d57fc4d5003b386f434f1500047fea8b7cc9d106385a7db81bc21df0e21f4cc9a88913196860751fbbae61c23c73c2283fa5965aa5',
  };
  const got = dongmanguoEsdkInternals.cascade(
    Buffer.from(vector.plaintext, 'hex'),
    [[vector.selector, Buffer.from(vector.key, 'hex')]],
    false
  );
  assert.equal(got.toString('hex'), vector.ciphertext);
  const back = dongmanguoEsdkInternals.cascade(
    got,
    [[vector.selector, Buffer.from(vector.key, 'hex')]],
    true
  );
  assert.equal(back.toString('hex'), vector.plaintext);
});
