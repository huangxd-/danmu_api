// 动漫共和国（Myuko Ktor Client）esdk-v3 传输层与 bootstrap 派生
// 按官方客户端 bootstrap 与 esdk-v3 协议实现，与 dan-any 参考实现逐字节对拍

import { createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

export const DONGMANGUO_APP_ID = '315891530526580736';
export const DONGMANGUO_PAYLOADS = Object.freeze([
  '3a881c742789416a',
  '997ade9f1b84679a',
  '60b97b4906521e31',
  '859a046e3fe1b4ab',
]);
export const DONGMANGUO_API_HOSTS = Object.freeze([
  'https://qbfbf.zshtys888.com',
  'https://rgxbm.xiaoxiangkj.com',
  'http://1.14.219.185:7090',
]);
export const DONGMANGUO_BASE_PATH = '/api/v1/app/client';
export const DONGMANGUO_UA = 'Myuko Ktor Client';

const SLOT_SECONDS = 2_592_000;
const KDF_C0 = Buffer.from('21caab4890ce93bbb7a4231991fff4dd', 'hex');
const KDF_C1 = Buffer.from('b434ed91730345e330f13b6a3c670fbf', 'hex');
const STEGO_MAGIC = Buffer.from([0x89, 0x50, 0x43, 0x47]);
const STEGO_MIN_TAIL = 56;

const RC4_S0 = Uint8Array.from([
  13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
  25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48,
  49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60,
  61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72,
  73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84,
  85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96,
  97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108,
  109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120,
  121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
  133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144,
  145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156,
  157, 158, 159, 160, 161, 162, 163, 164, 165, 166, 167, 168,
  169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180,
  181, 182, 183, 184, 185, 186, 187, 188, 189, 190, 191, 192,
  193, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204,
  205, 206, 207, 208, 209, 210, 211, 212, 213, 214, 215, 216,
  217, 218, 219, 220, 221, 222, 223, 224, 225, 226, 227, 228,
  229, 230, 231, 232, 233, 234, 235, 236, 237, 238, 239, 240,
  241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252,
  253, 254, 255, 0, 1, 2, 3, 4, 5, 6, 7, 8,
  9, 10, 11, 12,
]);

const BF_P = Uint32Array.from([
  0xFEA419AC, 0xE6D62830, 0xA2253DA2, 0xCEFCE58C, 0x49C0A676, 0x4862B258, 0x6E8A482D, 0x58AD454D, 0x2364BA6C, 0xD2A4EDD5, 0x8422B326, 0x871C70A7,
  0x20211645, 0x5B4506C1, 0xA9C78D23, 0xF4A82B4A, 0x34C4146A, 0xD93294CE,
]);

const BF_S = Uint32Array.from([
  0x0E03A044, 0x4A4B7304, 0x10DA350C, 0xD2BD03FB, 0x4E159E64, 0x38DB77EB, 0x92168D0A, 0x00041B44, 0xF1DDFCE9, 0x074AA94F, 0xC3DBE0FF, 0x670A87ED,
  0xB62B336C, 0xE0512A74, 0x9B38ECBB, 0xF78A6647, 0x3B2C6D2F, 0x0A358D6F, 0xF431F6CC, 0x53C967D1, 0xAD4EA1D4, 0xB03986DB, 0xE9490D70, 0x7BDDECEE,
  0x1E260A0D, 0x7A27F672, 0x5B115B38, 0x34F00510, 0x7EE049C6, 0xE4560281, 0x49A25EAC, 0x4636AE8F, 0xCFF7D9F7, 0x1FFCFE01, 0x94D1BD77, 0xFB27858D,
  0xC50C922C, 0xA96DE7AD, 0xC9E210B7, 0x5242AE1D, 0x8402E596, 0x0F5C7EB3, 0x70A0B211, 0xF1B07D28, 0x132A2106, 0xFE518D89, 0x934D8E0D, 0x1BA80C77,
  0x6F0249F5, 0xBD811DDC, 0x0F4737A1, 0x9066F4D4, 0x131A581E, 0x12300C0B, 0xAA8111DA, 0x9E004BB1, 0x3B58234D, 0x7F1CC975, 0x9758DD19, 0x6FE406D5,
  0x74C783D9, 0xD0A330BE, 0x254C4ED1, 0x8FFC5ED9, 0x54B953F7, 0x88472ACC, 0x5A6DFDBC, 0xD7F053C8, 0xA0642546, 0xC1506EFD, 0x8285C7DC, 0x0CBE8959,
  0xE73BDDED, 0x8525682F, 0xE94D9655, 0x8F1A6669, 0x373FF94A, 0xDCBCE01C, 0x750FF99E, 0xD5A00934, 0x06F4875A, 0x2A93358F, 0x5654D53E, 0xA05BE028,
  0xA6711BAD, 0x32A62C4F, 0x1665D134, 0x046A5F20, 0xD612774D, 0x51728F32, 0xECAC5E51, 0x7E859AEF, 0xAD98E3F6, 0xEEA45EA2, 0x76FFC7B6, 0x92CAFE4B,
  0xF7ED9E65, 0x2EAE1616, 0x703E54F0, 0x8A0BE7F5, 0x6355E240, 0x1793CED4, 0xBBE4D7D9, 0x57CCBA9B, 0x6C134BA5, 0x1FA345D6, 0xF9D14ADE, 0xE340D27C,
  0x651FB457, 0x538F7C7D, 0xA32658DF, 0xF6EAEDF7, 0x6DBD98C7, 0x7B1EA889, 0xF82A8A15, 0x1328DCA0, 0x2B90BC2D, 0xDDD69C46, 0x7BA28DDD, 0x0050F9DA,
  0x5391C221, 0xD4D63D38, 0x3E1DBC65, 0x68119C5B, 0x2DDE4D09, 0x560C25E1, 0x184E487D, 0xD955FF52, 0xC0D373AC, 0x330FC0A0, 0x0EF2BECC, 0x42B38E66,
  0xDA927F63, 0xB065F7B2, 0xDDAA0F3D, 0x98D19B4C, 0x0FBD5DD8, 0xDF61181C, 0xC3E8C3E9, 0x8492DCB1, 0xE5C0EB75, 0x2D9EC05E, 0x6EA6EF81, 0x9E127371,
  0x7EBAA3DC, 0x409FFDCB, 0x2B562A6B, 0x64307795, 0x0A76FCF7, 0x5CCAA3EF, 0xD76A7E79, 0x4ED21FFD, 0xAC8886FA, 0x9E6AC1FC, 0x48D27448, 0x9C1606D6,
  0x2BF598BE, 0x33FB608F, 0xEF61A9CA, 0x1A178432, 0x77A540E6, 0x8234DC6F, 0x53494A6A, 0x2CBB6342, 0x85FB3A01, 0x6ABE6115, 0xF00F390C, 0xC32621F5,
  0x5286D9A0, 0x2B8BB0BC, 0xCAC49D0B, 0xE14CF4A5, 0xBE283E45, 0xB4CA0F0A, 0xB6651B91, 0x7B6797B1, 0xBB47FA8A, 0xA9C2294B, 0xB72FDA95, 0x901B6024,
  0x3E4947F4, 0x0FC9EE37, 0x7B681134, 0x21B90BBF, 0x395FD569, 0x84D64E14, 0xC9DBC19F, 0x5B075B32, 0x1199C4B3, 0xE3996658, 0x2A8DFC22, 0x4819CD8B,
  0x78387C16, 0xC1B977DA, 0xC2364AB6, 0x08B59D5B, 0x0A6873CF, 0xD98A309E, 0x1C4CD75E, 0xEB2754EE, 0x76270989, 0xE019749D, 0x030FF73F, 0x5F5DBBCE,
  0xB056F7C4, 0x49C24FA3, 0x713335EB, 0xBE7798D8, 0x32858157, 0x17452D68, 0x759E97A3, 0x79FD48DE, 0x866C8E51, 0xA0104DF6, 0xE3EC54AC, 0x228CD448,
  0x2E8E815A, 0x1D6779E7, 0x997DB026, 0x4748F823, 0x7AD12455, 0xCBEDEE8D, 0x989C230C, 0x29C961F7, 0xAE62E43F, 0xCE9AD032, 0x46F18DE3, 0xC1C42ECA,
  0x9B2B6289, 0xF621EDC3, 0xB9771878, 0x593BA549, 0xDFE15806, 0x79EF569F, 0x347E2099, 0xA8EEE83C, 0x1BD953EC, 0x9C001CFF, 0x312E0F17, 0x8FD28FC2,
  0xBB735F39, 0xABD930EB, 0xFBD62E44, 0x91A98400, 0x372321FE, 0x6CF364EA, 0x5BD61E8B, 0x1AB0B931, 0x64996C4D, 0xC5B9B2C1, 0x4096975E, 0x32E885DC,
  0x69B50204, 0x55F0AEE3, 0x46ABDD06, 0x7CF7E275, 0x8D17137A, 0xBCB18192, 0xBAF47B9F, 0x2BD88BE1, 0x7B838D90, 0xFEDF2199, 0xBDF5CE74, 0x18622EE9,
  0x39D93287, 0x3AF3520E, 0xD3D96DC4, 0x4A0AC8FC, 0x9F6125BF, 0xB84A1961, 0xEE2CB21E, 0x24C3B141, 0x15594371, 0x0CFCD8B9, 0x937EB35C, 0x491460DB,
  0xEBDC294A, 0x94D1AE68, 0x1C56C15E, 0x89096C0B, 0x3D7BA712, 0x0B77F2AF, 0xE24B498E, 0x1F0A5062, 0xAB8F6735, 0x3D11C09C, 0xA02B4E7E, 0x6CC9C959,
  0x688002A9, 0xBC0A6BEF, 0x1A65974E, 0x5AF099BF, 0x68BAEC75, 0x014D2A93, 0xE77A6CBF, 0x6AF14BE8, 0x539236AA, 0x472AC992, 0xD0E0948F, 0x25A14BCD,
  0x72C7A87E, 0xA369CFDD, 0x7C0C149D, 0xD1B1EC51, 0x2807F2F7, 0x783D45B3, 0x6CD5CD2B, 0x1F1FE875, 0x0B4182D1, 0x0AF8D303, 0xF5BF0F22, 0x2B6078F6,
  0xFC712413, 0x9A124764, 0xA94E1CA0, 0xCA3DC294, 0xCDC81E19, 0x93D239A3, 0xFAB9F3E3, 0xC0DF6ED5, 0x5819640C, 0x296ABD73, 0xF008F4DE, 0xEDE259C3,
  0x8FB344EA, 0x81296B88, 0xB924E334, 0x56143086, 0x99B4545D, 0xE40A95ED, 0xD5EF16D9, 0x23A338E5, 0x778BDAEE, 0xA02ED87A, 0xF6D52542, 0x26FA4F92,
  0x6208E926, 0xE8E27355, 0x4603356F, 0xEA939F4C, 0x12F2D33A, 0x70057C43, 0x43B5CA29, 0x84326C22, 0xD0E94049, 0x17DF7174, 0x50E56A18, 0x43F127E3,
  0xD2534725, 0x805900F1, 0x44B1E51F, 0x580A34E7, 0xD87CAE03, 0xCA68C3E1, 0x3865D673, 0x2A268E2B, 0x0C7C3837, 0x55581263, 0x0BF7F9AF, 0xEAD5C383,
  0x6C905639, 0x68F767F7, 0x9AC08C1C, 0x606BB734, 0xE427603A, 0x909E348C, 0xDEE4F32A, 0xE11BC5A0, 0xE9A8E614, 0x2E37B1EC, 0xB922CB5D, 0x3C0716CC,
  0xD2798E8D, 0x0615BD28, 0x82E00BA6, 0xFD3FE1E0, 0xF888E5CF, 0x09D50B8D, 0x35010D7B, 0x1E7D02A2, 0xC411C167, 0x7C6A1128, 0x58A130AB, 0xD16FE528,
  0x6B7344D9, 0x4B77696C, 0xA4E1DC33, 0x34BDB24D, 0x8B55A909, 0x12CDD04D, 0x675B94D3, 0xAB02C7CB, 0x4117EE35, 0xD5DB8B89, 0x02C7935E, 0xDB890A51,
  0x5F57FFBF, 0x21F12C16, 0x57854401, 0x30C6BCDE, 0xDAE9C2DE, 0x64824594, 0x6943F37B, 0x6F407696, 0x1392BE0C, 0x94500582, 0x3ED531EA, 0xF3279D54,
  0x3D03590B, 0x62734820, 0x52CE64E1, 0xD378C51F, 0x27890285, 0xD8341A1D, 0x7208F6BF, 0xD218173F, 0x35ACB24A, 0xE70BF285, 0x1134E020, 0x58B0A863,
  0x824643BB, 0x36686E7F, 0x58D646E7, 0x93F4B775, 0x7F662C58, 0xAA058A06, 0x144D2832, 0xCF651C3B, 0xFB13E0C4, 0xE05042F1, 0x10C7249D, 0x7AE77A31,
  0x82F0DEF9, 0xC4621951, 0x13484655, 0x793E8AB2, 0x31F3AB24, 0x040C1073, 0xE667999C, 0x08E83EA1, 0xE950D8F8, 0xA2A79B9D, 0x1742F85B, 0x81D807A8,
  0x9C4D540F, 0x2F375FD6, 0x6A7E403F, 0x462931FA, 0x927C3F09, 0xD71C5142, 0x76582449, 0x4842C24B, 0xBB7F79D4, 0xFB5F59C3, 0xA6ABA4E5, 0x3D8ADA4B,
  0xC833DE1E, 0x372FFD46, 0xCEC52EED, 0xFB6EBC41, 0xF617829B, 0x3E50B3AE, 0xE946D7A1, 0x9725CFD3, 0x3587A9ED, 0x4B355038, 0x83EB5630, 0x47F7730F,
  0xE5857044, 0x4EE5C14F, 0x3217FF38, 0x6330CBF4, 0xC3697FF0, 0x5B77501E, 0xE4FF5C0B, 0xF9639916, 0x64AB0418, 0xACA2D879, 0xDDE77F7C, 0xF5F4FCFF,
  0x6C9F4461, 0x4F319FA7, 0xD49CD4A7, 0xE3B63095, 0xB199B59B, 0x5F507639, 0x30A00591, 0x49F052E5, 0x58847AEC, 0xC935EE14, 0x5733FEFD, 0xBC0AB55E,
  0x15C10040, 0x93C742ED, 0xAEDA113A, 0x757CD309, 0x33A82B2C, 0x4794B130, 0x184734EB, 0x67863328, 0x65EAC65C, 0x84AF0128, 0x73E75FFB, 0x8E2B5256,
  0xAFDC20B1, 0xB6E7DE07, 0xB1FEE07D, 0xF4159E88, 0xAA8548B7, 0x56B36BA6, 0x9794AFF1, 0xD9C755B6, 0xA8946188, 0xF2982669, 0xDB1DDF8E, 0xE96DEEF2,
  0x460F858D, 0x9AA286AA, 0x905BD12F, 0x149D3C75, 0x1D6C81E9, 0xBE4B6050, 0x769548C6, 0xD81F9BE8, 0x093D3B81, 0x70842262, 0x4CB3EB1F, 0x2ED6FC83,
  0x0054215F, 0x0D3534ED, 0xBFF75E74, 0xF4D1880C, 0x68F24726, 0x10F2593A, 0x7D71FA17, 0x135E0B6D, 0x5E5F00F3, 0xDBD63716, 0xD9B0ACCB, 0xA7EEC7F8,
  0xE82D30B2, 0x890F4F05, 0x35011A20, 0xC729E677, 0x35564BE3, 0xC0A39382, 0x61C42A12, 0xD4E2CF58, 0x84F2275D, 0xDC11B313, 0x696D89EB, 0x8E23F60F,
  0x0DE982CE, 0xD2ABB4B8, 0x2F20C7EE, 0xFA207978, 0xCAD265FB, 0xF27D7DA5, 0x3D6B28A6, 0x2F2B9BBD, 0x6C11E791, 0x453FE963, 0x853C99A4, 0x21A14836,
  0x7873E3B3, 0xC881E795, 0x5FD5266E, 0x3EFCFFB9, 0x5E314E84, 0x7389C031, 0x9C39FFDB, 0x00DAB234, 0xC90C996B, 0x396C93E7, 0xCE44A59A, 0xEFD18B0D,
  0xEE3B3A30, 0x4050022E, 0xC5BFF13D, 0x6C3B0950, 0x8FA49DD0, 0xF1316E3B, 0xF9389F21, 0x4E337E0E, 0xBEB4FE02, 0xF6E02977, 0x22EF64E6, 0x2B31D220,
  0xBC83FA8C, 0xCC6C37C6, 0x7AA861D4, 0x9CDF3186, 0x8FDC5461, 0xA1DA0A82, 0x71CD6FCC, 0x5E933D0C, 0x468F9F10, 0xB317FF56, 0x53CE595D, 0x3D47965B,
  0xDD30A12E, 0xB9D56AA3, 0x3F4F9CAE, 0x7FB6A3FD, 0x184B642F, 0xAC4FEF58, 0x79616D49, 0x04D8C586, 0x7145C296, 0x72E31E32, 0xBB9F7750, 0x9418D3D3,
  0x236F1738, 0xA5096045, 0x70099788, 0x3593C713, 0x8B7D1572, 0x94C52149, 0x7EE9F962, 0x07109D85, 0x24425258, 0x6D8C33E0, 0x77E36739, 0x7FDE524E,
  0x623FC256, 0xCCAEA4D0, 0x1E322BB2, 0xE5B47848, 0xDA601507, 0xF5C545A8, 0xD135FF52, 0x2A1E03BC, 0x64FDB9F5, 0xC7A1B171, 0x9DE76D07, 0x19A0D5E3,
  0x44C1B9B5, 0x2DC9BEE7, 0xD6D4E31B, 0xAEDCCD22, 0x0118C3A1, 0x7E7AA38C, 0x295F3779, 0x7E2F5D8A, 0xE574FE79, 0x9C5B9F44, 0x58586B46, 0x06E2F13D,
  0x0C9C6093, 0x692997E1, 0xFB8588B5, 0x482B2E81, 0x1CCE902B, 0x575F4F75, 0x98121D9F, 0xC7A37AA0, 0x8EF10305, 0x7ABA7C7A, 0xDBDE5E41, 0xB7FC3452,
  0x46EDBE59, 0x35D6BAE4, 0xB0CE1BFF, 0xA2B3B821, 0x2A1F9141, 0xD870CB4F, 0x45BF925F, 0x778F1738, 0xAC2C3B0F, 0x84A44E91, 0xB1ED8AF0, 0xAC3E97F8,
  0xB90DE7AB, 0x3557C09B, 0x3C72995D, 0x09A818C2, 0x3090E593, 0x961885E8, 0xA10E8EDB, 0x26110FD7, 0x784D0583, 0x2650EF60, 0xF18DAE8A, 0x8A0E5E2B,
  0xB035A53C, 0x9C98FC24, 0xADD42351, 0x78FD7E19, 0xFCAB4CCE, 0x8C018789, 0x8767D2AE, 0xB7A5FBCE, 0x8B56D4B3, 0x98AC14EF, 0x3AD2CD9F, 0x2EE8BE34,
  0xE56746A7, 0x6C128AA9, 0x288B24F5, 0xC1E60C28, 0xBE097ADE, 0x7213A87A, 0x731B413C, 0x08B4C303, 0xA9959048, 0xF32F33EA, 0x4E6E0147, 0x769E2895,
  0x90D25987, 0xEDD882FE, 0x5BD8CB0F, 0x527AE541, 0x288B8477, 0xE32223D7, 0x85E86E1A, 0x7C62ACB2, 0xD5678425, 0x3F73ACEE, 0x26224DCD, 0xD83BD907,
  0xC147DA84, 0x8AA6C91E, 0xEA452DE2, 0xA1E8E076, 0x26195E92, 0x372207B2, 0xFBB0539D, 0xFA3D6707, 0x12611783, 0x06519A84, 0x9F4199A1, 0xFCA37BF6,
  0x517AE222, 0x0E65CB19, 0x17A6B301, 0xAA1A4B4E, 0xCA359073, 0x447A68BA, 0x8DE8DE9E, 0x5E7DD594, 0xF85D6AC2, 0xC32F7F82, 0xE7B75C9B, 0x41D55D11,
  0x4291E410, 0x875243DA, 0xE00A2CD0, 0xCAC04781, 0x27025975, 0xD351F39A, 0x4AB54BEB, 0x5CA22358, 0x3694FACA, 0x97F56ECD, 0xB362173C, 0xDF13D19E,
  0x4080D484, 0x89043415, 0xAE229636, 0xDD288C8B, 0xE85B14E2, 0xA156EF34, 0x654BF4EA, 0x832997BB, 0xF00615ED, 0x0522AA0B, 0xADDEC71F, 0x267F5220,
  0xF7B1AF78, 0x86F17597, 0x74501473, 0x9E426EED, 0xD244943E, 0x55F9FF68, 0x47D5231E, 0xC66E399C, 0xB9B70312, 0x7AA0BDBC, 0x9834D2AC, 0x70271EC2,
  0xA8DFAD92, 0x60EA6448, 0xD21B0358, 0x52DCAA7C, 0x83897F01, 0x5FC43C1E, 0x82B3868E, 0x19672782, 0xF937DD2A, 0xC17796C1, 0xBC5B9269, 0xC9BBA699,
  0x99738A8A, 0xE7484389, 0x1952BB82, 0x882F0D7A, 0xBBB90241, 0x33CB37A3, 0xB89DEFEE, 0xC4EC6735, 0xF090745E, 0xC28A6C16, 0x15EAD249, 0xCA5FD244,
  0xCE5BB8AB, 0x853F1E84, 0xFC19AE28, 0xF39903A1, 0xF377800A, 0x616EF833, 0x3B33F2E4, 0x8A07A48F, 0xF1B1179C, 0x5960669D, 0x4786E7DD, 0x67869B77,
  0xDE6F13DF, 0xAAF4E386, 0x3AA0DC61, 0xE830B864, 0x74F31D4F, 0x68DE7C09, 0xFE9E875B, 0x97FC0B46, 0xAB8B6FF6, 0xA76732F4, 0x19F4ACDC, 0xA9F1EC43,
  0xC60E6805, 0x636E8908, 0x1C46DF9D, 0xEBCE0CE6, 0xFDC66BEF, 0xB3037575, 0x0704182D, 0x2067FC2D, 0x17C335F9, 0x31EAFC2C, 0x21BD8CDF, 0x3FB67E75,
  0xB8EC5659, 0x92AF6F1D, 0x1C78A86D, 0xB81353C8, 0x9CDACF34, 0xFA3AA882, 0xC93F23AA, 0x89B804D4, 0x9BAABBF8, 0xEA116875, 0xD1F9862F, 0xFCE3133B,
  0xD92E6E3A, 0xEB7ABC5C, 0x0BE2276C, 0x5DD20B6F, 0x13ED30CF, 0xFF4B9561, 0x29C8AF54, 0x8CA466EB, 0x81228104, 0x032FD792, 0x49641A3C, 0x07BF754E,
  0x5990B319, 0x4AD0D001, 0xCDB29664, 0xED50FD5C, 0x5D725EA6, 0x04856D85, 0xCB7A2E40, 0x8DA78BE5, 0x783AE86A, 0xB10A0EF3, 0x03E0339F, 0xDEB0C26D,
  0x3800BD5E, 0x0678164D, 0xD113A09A, 0x8EBAB0BB, 0x11D59E3F, 0x04C475F3, 0xBBF77F0E, 0xA77BA09B, 0x28EA823B, 0x3FC5D896, 0x2E12CC51, 0xAD853E9B,
  0x410BB9C2, 0x6DC85F00, 0xB3CF71AB, 0x2A796097, 0x44225E21, 0xC46DA0D7, 0xDA55FD3A, 0xE06369E3, 0x3BE8BE3E, 0x7CA559A4, 0x279F3E90, 0x86ED1828,
  0xE701A2DB, 0xC1DA81C6, 0x60B69190, 0x24C835FD, 0x7148CD4F, 0x35DE4E85, 0xED42FD3F, 0x10AF1585, 0xBD0AA5C0, 0xC0CDCE52, 0xFF7BAB38, 0xFEDCD612,
  0x271A12D5, 0x6DEE90CD, 0x9D9A8C01, 0x34A0BA4A, 0x8928308E, 0xDB340D9C, 0xC7BC183B, 0x54C98F59, 0xA0F538A1, 0xB5EA7D34, 0x33675A76, 0xC94DA6CF,
  0xDBFD6825, 0x1788840F, 0x183EBE4B, 0xF02B81AB, 0xF10E3814, 0x7EF9F7E4, 0x689CD63D, 0x6B91A32B, 0x39259FDA, 0x0012A18D, 0x8BEAEB6A, 0x4A82705D,
  0x86BE4E0E, 0x000EA81B, 0xFC140434, 0xBD4B6D4E, 0x17BDEFB2, 0xA3016051, 0xAB9E9E23, 0x13F67416, 0x95210B4D, 0xFF111D1A, 0x1FEB5FE8, 0x4F656C98,
  0x79AD9506, 0x7446AFBC, 0x1A4AF20B, 0x71F7CF25, 0x3DF0814C, 0xC9326F9C, 0x6A421744, 0xC3E0F5AF, 0x0A675F1D, 0xF4E78A5C, 0xF4A3310B, 0x8650D155,
  0x436641FB, 0x35112342, 0xB62815B4, 0x93E40AE5, 0x0CFE0E32, 0x974ECE62, 0x8381D872, 0xA76323D9, 0x97E0262B, 0x8027D2C4, 0xCC7E41DD, 0x0CB28530,
  0x528440B4, 0x9CEE6E09, 0x532F6E1A, 0x5CC42751, 0x36EC74EF, 0x62B85BA6, 0x2F364AB6, 0x20E78FD4, 0x7CB3E5BE, 0x13B2652E, 0xEB1864DE, 0x5461B0DF,
  0x5C4FF0CE, 0x5D8C91F2, 0x019F2679, 0x49FA2F82, 0xF8CCBDDA, 0x2E08B4D0, 0x10E39217, 0x919592A7, 0x23B34274, 0x6629B6B8, 0xBF647B6B, 0x759AD6EB,
  0xB4B6B0C4, 0x8D74F365, 0xE224CF7E, 0x3CC841D3, 0xD018F290, 0x1528AAE2, 0xE1DAA4D5, 0xFE999961, 0x1E94A80D, 0xA9002624, 0x3F2C87F7, 0xF29075E0,
  0x0E9C90E2, 0x337983EF, 0xB3BADF50, 0xA17B9CAA, 0xF2CDDB17, 0x37329CAC, 0xB6571CD7, 0x24BAB5A6, 0xA448A531, 0x956048F2, 0x5ACB08F9, 0x07932F55,
  0xA2F4619F, 0x990B5034, 0xA56A0AD9, 0x8061FE35,
]);

const B64_ALPHA = Buffer.from('ghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/abcdef', 'ascii');
const B64_INDEX = new Int16Array(256).fill(-1);
for (let i = 0; i < B64_ALPHA.length; i += 1) B64_INDEX[B64_ALPHA[i]] = i;

const ALGO_TABLE = Object.freeze({
  0x19: { algo: 2, keyLen: 16 },
  0x3b: { algo: 5, keyLen: 44 },
  0x75: { algo: 6, keyLen: 16 },
  0x82: { algo: 3, keyLen: 0 },
  0x9A: { algo: 4, keyLen: 16 },
  0xE4: { algo: 1, keyLen: 8 },
});
const SELECTOR_ALPHABET = [0x19, 0x3B, 0x75, 0x82, 0x9A, 0xE4];
const SALT_CODE = Buffer.from('wire-code-mask', 'ascii');
const SALT_INTEGRITY = Buffer.from('payload-integrity', 'ascii');
const CHUNK_SIZE = 65536;
const CHUNK_MAGIC = Buffer.from('ECSM', 'ascii');
const XTEA_DELTA = 0x481EAE9D;
const CHA_C = [0x6967416D, 0x48432063, 0x61684341, 0x754F5220];

function sha256(...parts) {
  return createHash('sha256').update(Buffer.concat(parts.map(toBuffer))).digest();
}

function hmacSha256(key, ...parts) {
  return createHmac('sha256', toBuffer(key)).update(Buffer.concat(parts.map(toBuffer))).digest();
}

function toBuffer(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

function u16be(value) {
  return Buffer.from([(value >> 8) & 0xFF, value & 0xFF]);
}

function u32be(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0, 0);
  return out;
}

function u64be(value) {
  const out = Buffer.alloc(8);
  let n = BigInt.asUintN(64, BigInt(value));
  for (let i = 7; i >= 0; i -= 1) {
    out[i] = Number(n & 0xFFn);
    n >>= 8n;
  }
  return out;
}

function r16be(buf, off) {
  return (buf[off] << 8) | buf[off + 1];
}

function r32be(buf, off) {
  return buf.readUInt32BE(off);
}

function r32le(buf, off) {
  return buf.readUInt32LE(off);
}

function w32le(buf, off, value) {
  buf.writeUInt32LE(value >>> 0, off);
}

function slotOf(timeSeconds) {
  return Number(BigInt.asUintN(48, BigInt(Math.trunc(timeSeconds / 3600))));
}

function twist(key, msg) {
  const k = Buffer.alloc(64, 0x36);
  const n = Math.min(key.length, 64);
  key.copy(k, 0, 0, n);
  const ipad = Buffer.from(k.map(b => b ^ 0x36));
  const opad = Buffer.from(k.map(b => b ^ 0x5C));
  return sha256(opad, sha256(ipad, msg));
}

function deriveCode(key, timeSeconds) {
  const mac = twist(key, u64be(slotOf(timeSeconds)));
  const nc = (mac[1] % 3) + 2;
  const out = [nc];
  let st = mac;
  for (let k = 0; k < nc; k += 1) {
    out.push(SELECTOR_ALPHABET[st[0] % 6]);
    const d = sha256(Buffer.from(st.map(b => b ^ 0x36)), Buffer.alloc(32, 0x36), Buffer.from([k]));
    st = sha256(Buffer.from(d.map(b => b ^ 0x5C)), Buffer.alloc(32, 0x5C), d);
  }
  return Buffer.from(out);
}

function maskCode(key, slot, raw) {
  const cm = hmacSha256(key, u64be(slot), SALT_CODE);
  const out = Buffer.from(raw);
  for (let i = 1; i < out.length; i += 1) out[i] ^= cm[(i - 1) & 0x1F];
  return out;
}

function rotl8(x, n) {
  return ((x << n) | (x >>> (8 - n))) & 0xFF;
}

function rotr8(x, n) {
  return ((x >>> n) | (x << (8 - n))) & 0xFF;
}

function algo1(key, data, dec) {
  const out = Buffer.alloc(data.length);
  let st = 0x5A;
  for (let i = 0; i < data.length; i += 1) {
    const b = data[i];
    if (dec) {
      out[i] = key[i & 7] ^ ((st + i) & 0xFF) ^ rotr8(b, 3);
      st = b;
    } else {
      st = rotl8(b ^ ((i + st) & 0xFF) ^ key[i & 7], 3);
      out[i] = st;
    }
  }
  return out;
}

function algo2(key, data) {
  const s = Buffer.from(RC4_S0);
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (s[i] + (i ^ 0xAA) + j + key[i & 0xF]) & 0xFF;
    const tmp = s[i]; s[i] = s[j]; s[j] = tmp;
  }
  const out = Buffer.alloc(data.length);
  let j1 = 0x11;
  let j2 = 0x22;
  for (let m = 0; m < data.length; m += 1) {
    j1 = (j1 + j2 + 1) & 0xFF;
    const t1 = s[j1];
    const j2n = (t1 + j2) & 0xFF;
    s[j1] = s[j2n]; s[j2n] = t1;
    const idx = ((s[j1] + t1) ^ key[m & 0xF]) & 0xFF;
    out[m] = s[idx] ^ data[m];
    j2 = j2n;
  }
  return out;
}

function b64Encode(data) {
  const out = Buffer.alloc(Math.ceil(data.length * 4 / 3));
  let pos = 0;
  for (let i = 0; i < data.length; i += 3) {
    const b0 = data[i];
    const b1 = i + 1 < data.length ? data[i + 1] : 0;
    const b2 = i + 2 < data.length ? data[i + 2] : 0;
    out[pos++] = B64_ALPHA[b0 >> 2];
    out[pos++] = B64_ALPHA[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < data.length) out[pos++] = B64_ALPHA[((b1 & 0xF) << 2) | (b2 >> 6)];
    if (i + 2 < data.length) out[pos++] = B64_ALPHA[b2 & 0x3F];
  }
  return out.subarray(0, pos);
}

function b64Decode(data) {
  const out = Buffer.alloc(Math.floor(data.length * 3 / 4));
  let pos = 0;
  for (let i = 0; i + 4 <= data.length; i += 4) {
    const c0 = B64_INDEX[data[i]];
    const c1 = B64_INDEX[data[i + 1]];
    const c2 = B64_INDEX[data[i + 2]];
    const c3 = B64_INDEX[data[i + 3]];
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error('esdk: bad base64 byte');
    out[pos++] = ((c0 << 2) | (c1 >> 4)) & 0xFF;
    out[pos++] = (((c1 & 0xF) << 4) | (c2 >> 2)) & 0xFF;
    out[pos++] = (((c2 & 3) << 6) | c3) & 0xFF;
  }
  const rem = data.length % 4;
  if (rem === 3) {
    const c0 = B64_INDEX[data[data.length - 3]];
    const c1 = B64_INDEX[data[data.length - 2]];
    const c2 = B64_INDEX[data[data.length - 1]];
    if (c0 < 0 || c1 < 0 || c2 < 0) throw new Error('esdk: bad base64 byte');
    out[pos++] = ((c0 << 2) | (c1 >> 4)) & 0xFF;
    out[pos++] = (((c1 & 0xF) << 4) | (c2 >> 2)) & 0xFF;
  } else if (rem === 2) {
    const c0 = B64_INDEX[data[data.length - 2]];
    const c1 = B64_INDEX[data[data.length - 1]];
    if (c0 < 0 || c1 < 0) throw new Error('esdk: bad base64 byte');
    out[pos++] = ((c0 << 2) | (c1 >> 4)) & 0xFF;
  }
  return out.subarray(0, pos);
}

function xteaEnc(k, v0, v1) {
  let s = 0;
  for (let i = 0; i < 32; i += 1) {
    s = (s - XTEA_DELTA) >>> 0;
    const mix0 = (((k[0] + ((v1 << 5) >>> 0)) >>> 0) ^ (k[1] + (v1 >>> 3)) ^ (v1 + s)) >>> 0;
    v0 = (v0 + mix0) >>> 0;
    const mix1 = (((k[2] + ((v0 << 5) >>> 0)) >>> 0) ^ (s + v0) ^ (k[3] + (v0 >>> 3))) >>> 0;
    v1 = (v1 + mix1) >>> 0;
  }
  return [v0, v1];
}

function xteaDec(k, v0, v1) {
  let s = (-32 * XTEA_DELTA) >>> 0;
  for (let i = 0; i < 32; i += 1) {
    const mix1 = (((k[2] + ((v0 << 5) >>> 0)) >>> 0) ^ (s + v0) ^ (k[3] + (v0 >>> 3))) >>> 0;
    v1 = (v1 - mix1) >>> 0;
    const mix0 = (((k[0] + ((v1 << 5) >>> 0)) >>> 0) ^ (s + v1) ^ (k[1] + (v1 >>> 3))) >>> 0;
    v0 = (v0 - mix0) >>> 0;
    s = (s + XTEA_DELTA) >>> 0;
  }
  return [v0, v1];
}

function pkcs7Pad(data, bs) {
  const n = bs - (data.length % bs);
  return Buffer.concat([data, Buffer.alloc(n, n)]);
}

function pkcs7Unpad(data, bs) {
  if (!data.length) return data;
  const pad = data[data.length - 1];
  if (pad < 1 || pad > bs || data.length < pad) return data;
  for (let i = data.length - pad; i < data.length; i += 1) {
    if (data[i] !== pad) return data;
  }
  return data.subarray(0, data.length - pad);
}

function algo4(key, data, dec) {
  const k = [r32be(key, 0), r32be(key, 4), r32be(key, 8), r32be(key, 12)];
  const inp = dec ? data : pkcs7Pad(data, 8);
  const out = Buffer.alloc(inp.length);
  for (let i = 0; i < inp.length; i += 8) {
    const [r0, r1] = dec
      ? xteaDec(k, r32be(inp, i), r32be(inp, i + 4))
      : xteaEnc(k, r32be(inp, i), r32be(inp, i + 4));
    out.writeUInt32BE(r0, i);
    out.writeUInt32BE(r1, i + 4);
  }
  return dec ? pkcs7Unpad(out, 8) : out;
}

function chaQr(x, a, b, c, d) {
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = ((x[d] ^ x[a]) << 15 | ((x[d] ^ x[a]) >>> 17)) >>> 0;
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = ((x[b] ^ x[c]) << 11 | ((x[b] ^ x[c]) >>> 21)) >>> 0;
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = ((x[d] ^ x[a]) << 9 | ((x[d] ^ x[a]) >>> 23)) >>> 0;
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = ((x[b] ^ x[c]) << 6 | ((x[b] ^ x[c]) >>> 26)) >>> 0;
}

function chachaBlock(key44, counter) {
  const x = [...CHA_C];
  for (let i = 0; i < 8; i += 1) x.push(r32le(key44, i * 4));
  x.push(counter >>> 0);
  for (let i = 0; i < 3; i += 1) x.push(r32le(key44, 32 + i * 4));
  const init = [...x];
  for (let i = 0; i < 10; i += 1) {
    chaQr(x, 0, 4, 8, 12); chaQr(x, 1, 5, 9, 13); chaQr(x, 2, 6, 10, 14); chaQr(x, 3, 7, 11, 15);
    chaQr(x, 0, 5, 10, 15); chaQr(x, 1, 6, 11, 12); chaQr(x, 2, 7, 8, 13); chaQr(x, 3, 4, 9, 14);
  }
  const out = Buffer.alloc(64);
  for (let i = 0; i < 16; i += 1) w32le(out, i * 4, (x[i] + init[i]) >>> 0);
  return out;
}

function algo5(key, data) {
  const out = Buffer.alloc(data.length);
  let ctr = 1;
  for (let i = 0; i < data.length; i += 64) {
    const ks = chachaBlock(key, ctr);
    ctr = (ctr + 1) >>> 0;
    const end = Math.min(i + 64, data.length);
    for (let j = i; j < end; j += 1) out[j] = data[j] ^ ks[j - i];
  }
  return out;
}

function bfF(s, x) {
  let v = (s[0][(x >>> 24) & 0xFF] + s[1][(x >>> 16) & 0xFF]) >>> 0;
  v = (v ^ s[2][(x >>> 8) & 0xFF]) >>> 0;
  return (v + s[3][x & 0xFF]) >>> 0;
}

function bfRounds(p, s, l, r) {
  for (let i = 0; i < 16; i += 1) {
    l = (l ^ p[i]) >>> 0;
    r = (r ^ bfF(s, l)) >>> 0;
    [l, r] = [r, l];
  }
  return [r, l];
}

function bfEncBlock(p, s, l, r) {
  const [v0, v1] = bfRounds(p, s, l, r);
  return [(v0 ^ p[17]) >>> 0, (v1 ^ p[16]) >>> 0];
}

const bfScheduleCache = new Map();

function bfKeySchedule(key16) {
  const cacheKey = key16.toString('hex');
  const cached = bfScheduleCache.get(cacheKey);
  if (cached) return cached;
  const p = Uint32Array.from(BF_P);
  const s = Array.from({ length: 4 }, (_, b) => Uint32Array.from(BF_S.subarray(b * 256, b * 256 + 256)));
  for (let i = 0; i < 18; i += 1) {
    let w = 0;
    for (let t = 0; t < 4; t += 1) w = ((w << 8) | key16[(i * 4 + t) % key16.length]) >>> 0;
    p[i] = (p[i] ^ w) >>> 0;
  }
  let l = 0;
  let r = 0;
  for (let i = 0; i < 18; i += 2) {
    [l, r] = bfEncBlock(p, s, l, r);
    p[i] = l; p[i + 1] = r;
  }
  for (let b = 0; b < 4; b += 1) {
    for (let i = 0; i < 256; i += 2) {
      [l, r] = bfEncBlock(p, s, l, r);
      s[b][i] = l; s[b][i + 1] = r;
    }
  }
  const schedule = { p, s };
  bfScheduleCache.set(cacheKey, schedule);
  if (bfScheduleCache.size > 64) bfScheduleCache.delete(bfScheduleCache.keys().next().value);
  return schedule;
}

function algo6(key, data, dec) {
  const { p, s } = bfKeySchedule(key);
  if (!dec) {
    const padded = pkcs7Pad(data, 8);
    const out = Buffer.alloc(padded.length);
    for (let i = 0; i < padded.length; i += 8) {
      const [l, r] = bfEncBlock(p, s, r32be(padded, i), r32be(padded, i + 4));
      out.writeUInt32BE(l, i);
      out.writeUInt32BE(r, i + 4);
    }
    return out;
  }
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 8) {
    let l = (r32be(data, i + 4) ^ p[16]) >>> 0;
    let r = (r32be(data, i) ^ p[17]) >>> 0;
    for (let rnd = 15; rnd >= 0; rnd -= 1) {
      const newL = (r ^ p[rnd]) >>> 0;
      const newR = (l ^ bfF(s, r)) >>> 0;
      l = newL; r = newR;
    }
    out.writeUInt32BE(l, i);
    out.writeUInt32BE(r, i + 4);
  }
  return pkcs7Unpad(out, 8);
}

function cascade(data, entries, dec = false) {
  let buf = data;
  const order = dec ? [...entries].reverse() : entries;
  for (const [selector, key] of order) {
    const { algo } = ALGO_TABLE[selector];
    if (!algo) throw new Error(`esdk: unknown selector ${selector}`);
    if (algo === 1) buf = algo1(key, buf, dec);
    else if (algo === 2) buf = algo2(key, buf);
    else if (algo === 3) buf = dec ? b64Decode(buf) : b64Encode(buf);
    else if (algo === 4) buf = algo4(key, buf, dec);
    else if (algo === 5) buf = algo5(key, buf);
    else if (algo === 6) buf = algo6(key, buf, dec);
  }
  return buf;
}

function packCt(plaintext, entries) {
  if (plaintext.length <= CHUNK_SIZE) return [0, cascade(plaintext, entries)];
  const parts = [];
  const count = Math.ceil(plaintext.length / CHUNK_SIZE);
  for (let i = 0; i < plaintext.length; i += CHUNK_SIZE) {
    const blk = cascade(plaintext.subarray(i, i + CHUNK_SIZE), entries);
    parts.push(u32be(blk.length), blk);
  }
  return [1, Buffer.concat([CHUNK_MAGIC, u32be(CHUNK_SIZE), u32be(count), ...parts])];
}

function unpackCt(chunked, ct, entries) {
  if (chunked === 0) return cascade(ct, entries, true);
  if (ct.length < 12 || !ct.subarray(0, 4).equals(CHUNK_MAGIC)) throw new Error('esdk: bad chunk magic');
  const count = r32be(ct, 8);
  let off = 12;
  const parts = [];
  for (let i = 0; i < count; i += 1) {
    const len = r32be(ct, off);
    off += 4;
    if (off + len > ct.length) throw new Error('esdk: truncated chunk');
    parts.push(cascade(ct.subarray(off, off + len), entries, true));
    off += len;
  }
  return Buffer.concat(parts);
}

function cTruncDiv(a, b) {
  return Math.trunc(a / b);
}

export function deriveBootstrapCandidates(payloads = DONGMANGUO_PAYLOADS, appId = DONGMANGUO_APP_ID, timeSeconds = Math.floor(Date.now() / 1000)) {
  const [p0, p1, p2, p3] = payloads.map(hex => Buffer.from(hex, 'hex'));
  const key = Buffer.concat([
    Buffer.from(p0.map((b, i) => b ^ KDF_C0[i])),
    Buffer.from(p1.map((b, i) => b ^ KDF_C0[8 + i])),
    Buffer.from(p2.map((b, i) => b ^ KDF_C1[i])),
    Buffer.from(p3.map((b, i) => b ^ KDF_C1[8 + i])),
  ]);
  const slot = cTruncDiv(Math.trunc(timeSeconds), SLOT_SECONDS);
  return [slot, slot - 1, slot + 1].map(s =>
    createHmac('sha512', key).update(`bootstrap:${appId}:${s}`, 'ascii').digest()
  );
}

export function parseBootstrapStego(image) {
  if (image.length < 4 || image[0] !== 0xFF || image[1] !== 0xD8) throw new Error('bootstrap: not a JPEG');
  let i = 2;
  let tail = null;
  let inScan = false;
  while (i < image.length) {
    if (image[i] !== 0xFF) { i += 1; continue; }
    let j = i;
    while (j < image.length && image[j] === 0xFF) j += 1;
    if (j >= image.length) break;
    const marker = image[j];
    if (marker === 0xD9) { tail = j + 1; break; }
    if (marker === 0xDA) { inScan = true; i = j + 1; continue; }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i = j + 1; continue; }
    if (j + 3 > image.length) break;
    const seglen = r16be(image, j + 1);
    i = j + 1 + seglen;
    inScan = false;
  }
  if (tail === null || image.length - tail < STEGO_MIN_TAIL) throw new Error('bootstrap: no stego tail');
  if (!image.subarray(tail, tail + 4).equals(STEGO_MAGIC)) throw new Error('bootstrap: bad stego magic');
  const plen = image.readInt32BE(tail + 4);
  if (plen <= 0 || plen % 16 || plen !== image.length - tail - STEGO_MIN_TAIL) {
    throw new Error(`bootstrap: bad payload length ${plen}`);
  }
  const iv = image.subarray(tail + 8, tail + 24);
  const ct = image.subarray(tail + 24, tail + 24 + plen);
  const mac = image.subarray(tail + 24 + plen, tail + 56 + plen);
  return { iv, ct, mac };
}

export function decodeBootstrapImage(image, candidates) {
  const { iv, ct, mac } = parseBootstrapStego(image);
  for (const cand of candidates) {
    const aesKey = cand.subarray(0, 32);
    const macKey = cand.subarray(32, 64);
    if (!hmacSha256(macKey, iv, ct).equals(mac)) continue;
    const decipher = createDecipheriv('aes-256-cbc', aesKey, iv);
    decipher.setAutoPadding(false);
    const clear = Buffer.concat([decipher.update(ct), decipher.final()]);
    const pad = clear[clear.length - 1];
    if (pad < 1 || pad > 16 || clear.subarray(clear.length - pad).some(b => b !== pad)) {
      throw new Error('bootstrap: bad PKCS#7 padding');
    }
    return JSON.parse(clear.subarray(0, clear.length - pad).toString('utf8'));
  }
  return null;
}

export function esdkEncryptWithCode(key, plaintext, timeSeconds, raw, rng = randomBytes) {
  const entries = [...raw.subarray(1)].map(sel => [sel, rng(ALGO_TABLE[sel].keyLen)]);
  const code = maskCode(key, slotOf(timeSeconds), raw);
  const zone = Buffer.concat(entries.map(([, subKey]) => Buffer.concat([u16be(subKey.length), subKey])));
  const [chunked, ct] = packCt(plaintext, entries);
  const prefix = Buffer.concat([
    Buffer.from([3, chunked]),
    u64be(slotOf(timeSeconds)),
    Buffer.from([code.length]),
    code,
    u16be(zone.length),
    zone,
    ct,
  ]);
  return Buffer.concat([prefix, hmacSha256(key, SALT_INTEGRITY, prefix)]);
}

export function esdkEncrypt(key, plaintext, timeSeconds, rng = randomBytes) {
  return esdkEncryptWithCode(key, plaintext, timeSeconds, deriveCode(key, timeSeconds), rng);
}

export function esdkDecrypt(key, wire) {
  if (wire.length < 44) throw new Error('esdk: wire too short');
  const slot = Number(wire.readBigUInt64BE(2));
  const clen = wire[10];
  const code = wire.subarray(11, 11 + clen);
  const raw = maskCode(key, slot, code);
  const sels = raw.subarray(1);
  const p = wire.subarray(11 + clen);
  const wlen = r16be(p, 0);
  const zone = p.subarray(2, 2 + wlen);
  const entries = [];
  let off = 0;
  let idx = 0;
  while (off < zone.length) {
    const len = r16be(zone, off);
    off += 2;
    entries.push([sels[idx], zone.subarray(off, off + len)]);
    off += len;
    idx += 1;
  }
  const ct = p.subarray(2 + wlen, p.length - 32);
  if (!hmacSha256(key, SALT_INTEGRITY, wire.subarray(0, wire.length - 32)).equals(p.subarray(p.length - 32))) {
    throw new Error('esdk: integrity MAC mismatch');
  }
  return unpackCt(wire[1], ct, entries);
}

export const dongmanguoEsdkInternals = Object.freeze({
  deriveCode,
  maskCode,
  cascade,
  algo1,
  algo2,
  algo4,
  algo5,
  algo6,
  b64Encode,
  b64Decode,
  bfF,
  bfRounds,
  bfKeySchedule,
  bfEncBlock,
  ALGO_TABLE,
  SELECTOR_ALPHABET,
});
