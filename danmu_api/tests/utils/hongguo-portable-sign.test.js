// 鸿蒙/番茄 v04.10.03 便携签名器：对照 openhongguo v0.4.1 Go 测试向量与固定熵输出
// 向量来源：internal/protocol/sign/testdata/{f13_v5.txt,headers_v5.tsv,medusa_v5.tsv}

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  signHongguoPortableRequest,
  signHongguoPortableRequestWithEntropy,
  hongguoPortableInternals as I,
} from '../../utils/hongguo-portable-sign.js';

const F13_VECTORS = [
  {
    "raw": "7726ede5e1d4a6f0496bd9ee9c9bc78fb73a954ac3cd17d7869ea2ee647b7b631a37f77bcab869ebbb9a215327aaaf4e94fb3e70",
    "variant": 5,
    "want": "a98bb813909f9e77891bc9b729d71f5749cf3c53"
  },
  {
    "raw": "1dc64f38bc40021e2a2b4e3c61219cec99ce8eb555186598dbc7dc83407411f652fc0cb8a25bba5a3ffc6065675dd244b8709a70",
    "variant": 5,
    "want": "1533220459c0e87ba6f45d54b64d34590af433d5"
  },
  {
    "raw": "e36062702b8dda4c655ee91abb56a4fc86fdd6d151e5d865822cb01d9067b9f4eaf3572bc0321d97c42369fd4c3ff0b9577eb765",
    "variant": 5,
    "want": "b94390621173b2eb4c34247a1811ca2710d9373d"
  },
  {
    "raw": "d4af8542de4cd1eff60d1599140b49fc6d5ce429cb56c33211175a2c09a2bd66bf4e27df8039fa026c81de830a37aecb55cd4768",
    "variant": 5,
    "want": "103002516115635bb4397b1de43b936a4b42e5f6"
  },
  {
    "raw": "bfd8fccfd61a8a67db2988b35971e5986a06fca063477c948abae492da7bc27db57ba13d27eea2b11e98aa9d38b5004d0a7fdb69",
    "variant": 5,
    "want": "48fced9ce15b54e63d28e6c04cbccfa79acbdb0a"
  },
  {
    "raw": "01e04165639528e8048ed8aec3292d7a90131b96de6a8ff6d214a8284ac6f9aba361a899c0b4f88bc3b81ad77ab2f4c2db431c69",
    "variant": 5,
    "want": "f44f386c337784e0dfeefc666d9ee81c0a95a3bd"
  },
  {
    "raw": "3e02272b44d8b9b09532acb0013ac56fdb5d552a9e409410a0c1003d10faf0bee6596dae8f5ea6c2d8a5f854efd6d370d6431c69",
    "variant": 5,
    "want": "e610d1abd936a5e155ef5224bed0721348e752b7"
  },
  {
    "raw": "ba8cba29e119813a0d91110969f40c2f3618b33d54f6fd1d809f2b9ac4fc714b07b05a4ca605ab49ab885cc87647da7c3a73b068",
    "variant": 5,
    "want": "677b705f6c8677acbef028b783b6a3859b281f93"
  },
  {
    "raw": "6eb0e2d95a64e9552fee5dc876c5193930c6a542cb42dc6f8ab76969b07417fb9f863826f94e66ed2deb1e81f049c24dbb213674",
    "variant": 5,
    "want": "9098f552367542f435909cda9d39749c82b17a26"
  },
  {
    "raw": "b5b8d61826f6e0a90270afa5cf37a6f79770f742b9abbfa0c3422ed0fe953523bfe09886d4aeeba112eee8435dbcb9aac12effeb",
    "variant": 5,
    "want": "dcb2c484e96ff313bc66b851aedd54319a95dfa6"
  },
  {
    "raw": "4103ab48799802e1c9ccc56750b1f499b718dd6296c4266310ac7be804f483a2d51b732ec44248ce1af9f6f25607622b6e18f867",
    "variant": 5,
    "want": "0f9a18cfb317e23840168bed0d9908d652585030"
  },
  {
    "raw": "895bc1dd9b34a4394158c913156a3037d0e0636e4390433350f5ad4d2cd567a5cac073c46a63ea083d10bb782a4c2015d3431c69",
    "variant": 5,
    "want": "a101db5deee36a8e2f17699f0c9b2dd442c9b12c"
  },
  {
    "raw": "38c7f82f1c83f708aa457660204886965fd14f43063600e43637e0bc4eb0b38cae11c24bfe6096493a60f7ee80f95c8eb4431c69",
    "variant": 5,
    "want": "75b08e08f3216d3ed01650475eabe3f7091ceda1"
  },
  {
    "raw": "1bc1ffe07101ce116efeabfacbab701aeb4fbfe380538bb18d0230b847e938728f91f71373850f22945fd1c9d2ce8003392bf36d",
    "variant": 5,
    "want": "036c46298027bfe712bcbf7d7f948f7200aa367d"
  },
  {
    "raw": "629a903935ea449d47fc0dfb29fae31c6f5d112ea17e55285860cdd75b2a753849bbd8b2088fedb1479314d4d6f9f53e00e0d16b",
    "variant": 5,
    "want": "49c53b1793cf51e14a21f744b228e70c5a275aa4"
  },
  {
    "raw": "c498a5feb4adb9436ba33934c1c8b1ec93d4a356e219901c9da216a23a3bf78522a444026a6e127062d8ccf794ec4151fd9ecb6a",
    "variant": 5,
    "want": "36b622e28f674295003579f7dba557afc19ad469"
  },
  {
    "raw": "fbf750d1c11024d1840cbee84049eb701a9c042285a40bfdb049a194714981e13e7c50203f2ed3830822a73f6308a97c92606b3b",
    "variant": 5,
    "want": "60bd8bae2e4fe8efa4031f1c482017978a18596c"
  },
  {
    "raw": "ebfe5cadf33c000762109895f9af237ba2daa72a095f46d1b5db978f8a4ea3db07bab3b403c052eea1f645c1164f12361064ab13",
    "variant": 5,
    "want": "fe117a8a25f2d26dc1ddf7021cdf23935acfd5ab"
  },
  {
    "raw": "e48779a0364638d34e549a6c888be1760c6fb3fe2bab3db147cf797f986010f347bc837a91d903b1fa08c20c0456796bbb431c69",
    "variant": 5,
    "want": "7fd4e3a67f4b0e60e4038c3db683756d89cc5d8f"
  },
  {
    "raw": "ef0d169e76e206e550104a199273457e5a0314d1cd07437503f3356c52b1306f79764ca9e39bb262a24c6006a6886ef2a2431c69",
    "variant": 5,
    "want": "60c5f6fe79661d16febbf3cb1858fd691367270b"
  },
  {
    "raw": "2f93e6a829558cb92d9bf1114ee7e87d0d6942e1ec3bb789a7a2b5bc1eb87b28bf139057eaa4b162aed4016e99d44b1c006f4a67",
    "variant": 12,
    "want": "ea52b57a285f77fe0d88832dd05431040149a450"
  },
  {
    "raw": "113ead29810a18a113bd29d54667825fb0c4a318e18087cc03e1d33ffc580b27350f565551e00b0046260b46ab7433f3f0e8ed6d",
    "variant": 12,
    "want": "1b06ab72a39593f2927cbef97701cae7c060bdba"
  },
  {
    "raw": "797ad5fcedd17ddc3ca34dd3fdd3726420ac074ac98f0cd0f1c653e5925e2d25490976c17e2e215b00a78edcab641f0e3191fa70",
    "variant": 12,
    "want": "f44b67b54bb362be5663455a7db1732142657a81"
  },
  {
    "raw": "e72096b67b81788eb8f4ccab2dd98b532d9f15ac72adf74dd59ff2da96a820e5bf13750c19fc754ace2f6008179b42115bf026e5",
    "variant": 12,
    "want": "28614ac903b0a2a4df77b31d2abb98ecd2959a11"
  },
  {
    "raw": "273e5a30d07e1f97896e874d0d06522c64e3e1b1c5c9ad98f751c106366e9c46a5d287c64ec4a6d1e82361c40a7162dfc918af6b",
    "variant": 12,
    "want": "761261aaeba882cdfea6960c555ef01403fcf4eb"
  },
  {
    "raw": "560da074a1117df1d57a807f5b3dfb53cbc06853e50bccaca6bad0cc4642140ff70cde8433ff8039a9723fc07bf480c5a3431c69",
    "variant": 12,
    "want": "fcf40a777669551e7d2cc2511ea81207c847473d"
  },
  {
    "raw": "8fac3105b01109447c80354f4f99737f0094c059d4a00038442fa04dd5e165876a4b7b3825ba1f35401c5585b3c56450b2431c69",
    "variant": 12,
    "want": "dabc802f8ee8cdaad1569e6705dced1d1aaba5e8"
  },
  {
    "raw": "c6ec84ec1a7654ef63009092c6fe027b94d15ab91d39f2db5191527f06341282abb81f31be94dbf0f53e7e75b9702849a7431c69",
    "variant": 12,
    "want": "ba2db31dd50b8e1a939ecb8dbda3916b8b74da76"
  },
  {
    "raw": "abc464c5f34647040d61e8dc9d948f1b23c6a0edb46a452f7ba5779fce4d757ae7253cb2d93746b3695493465ccdcdf76142e36c",
    "variant": 12,
    "want": "fffe2ac127c4cacf4a3844b30da4502e9159027d"
  },
  {
    "raw": "d4aa50146d2535bea038fecf61baa146c8e83fd11182df01060a7901b6d3de9ff1d99fe4753d513793e9f06f385f24a2ad431c69",
    "variant": 12,
    "want": "c6dd3415575a2e06d24209c9119fcb485ac8b1f0"
  },
  {
    "raw": "9ece71d8f004b4b012f4fdaef72e57b62754eae19d4b464411d09d853cb5b2fbe14a9c6ac2efa808da572a4829d65c82b1431c69",
    "variant": 12,
    "want": "14d9b7b48d45aa09daaed9563feb27821bcb66d7"
  },
  {
    "raw": "2e246b69253206ec3df5c77bd9d3cd1f0730b4419165310b35f8df6b296148017a07965684c4016033c991437bf2a0eed13ea24e",
    "variant": 12,
    "want": "0de48d411670ae17f4ab4bd1161e9ebf908f98f8"
  },
  {
    "raw": "e39d7759db132234fdd94965d90b473314de1de8e006115e17f7e7abf394ad42310741974f32796c6a9bb43b1f41a0c8a2e2d944",
    "variant": 12,
    "want": "4577049b4ce50be1ebed201f9b019a1e932202d5"
  },
  {
    "raw": "34b8125d2774b6c0e81f422e80338dd4b807141fd3a46436ca46bb180065096ca41acc23c78fdd51620c14c09d22ac03c5431c69",
    "variant": 12,
    "want": "1a42293429b8501da489722a8dbcdfe4139474b0"
  },
  {
    "raw": "1c9725aa8579fa8f565f4b98c57d5ac2b5d778bdc00c322165a0991f7c73b529d8d8da9b95fe7e992fe7cad635ac34b5f56a3fed",
    "variant": 12,
    "want": "bc741f92e30d64bd9747c113f0dad8fd1999721d"
  },
  {
    "raw": "1348c3636e383aba82575c853aacce71d946e286c68de2e21df1f095f3807a44acfcee506447f45f6020f98c48dda027c3431c69",
    "variant": 12,
    "want": "11d3b9cb4857fd55fa38e8985b3f5c721bfbb897"
  },
  {
    "raw": "a45d07bc6c49b56b9b5c5813ae341119b873b9a18672f765c85bab0384189c092c3c82d8371fc6163f040bbf4b470f72f7478c66",
    "variant": 12,
    "want": "d5689e14cff3b776f13c8ea88c43ef901a91437a"
  },
  {
    "raw": "f12481abc537ad94bce4c76dbf2e959e0e9034755912e33febd9b26bd5c31ccf508142c5b8cfe86271ae1403d6d4a999c4431c69",
    "variant": 12,
    "want": "2ecab2c8e713c13ee9b429d5ff327543db567ae0"
  },
  {
    "raw": "60d494246563cde9c23447dd901ae05dd172ec6c06db9ba4edaee069d723004e921b0c0076745c8e0da7fdfdbdc3333b3fc66c6e",
    "variant": 12,
    "want": "346205d60371f41f912cb3518ffe87b590ec98a7"
  },
  {
    "raw": "ffeb01ca878d130c7e247e3b42cba5c7ef5606eed20ca237a8c06de5a78bd1c903194fb1e3c3d25a1ef364ef5a9cffb657244369",
    "variant": 12,
    "want": "8e09302381ca897db5de727d0e53cc5dcae9de00"
  },
  {
    "raw": "e70d289eafa40083928740f020b27d66efeb944bba48cfb1a504689568420e9a9517df1ffc7dbe7e2dc5919955102cabd07f5c0c",
    "variant": 5,
    "want": "27993a4441144e160e51934b911e8ebbdaefc2d6"
  },
  {
    "raw": "a9e3bc03f2e31f1374b454b5b0b6ff6e6994750c7c1ef1f3428003b1472d7ebda8220df014cca82df2f3c76519d0c2ce5d983195",
    "variant": 5,
    "want": "dbb26cd3486683b8d7b98abb5b07697d41b41f2f"
  },
  {
    "raw": "4909a0aa8155978ffb9d614e33c6021571321db9115c9d90bfc7c4587bf7fec0464fd85360efd214621e13dba72955e8a4431c69",
    "variant": 5,
    "want": "a3bcdfe3e63dae314e7695dd5d720b6f032570c3"
  },
  {
    "raw": "aff3437b3e0638e1e6c2c080b210290260a99b7117f271c412321cf2d3e483c12add457eed709419647ac3891b71cbcf264aad6c",
    "variant": 5,
    "want": "9260989e6c2a4d78c417528ee7517231ca2905d7"
  },
  {
    "raw": "d3e2975e98841417ab195e42f77d4322eff1b6c7f5db1d4a4778a1dd4ad4d922bccda4e2f6ab6c72fd3b3b3d290fc831c2084f67",
    "variant": 5,
    "want": "18247fe199c57bd017c609f6508283a6c1f48491"
  },
  {
    "raw": "b44b0bb06a157f123b41928df58e53256b3719910ff857f2679d4689011cb7433b365ad5794d144136f97a0e9b404e83a5431c69",
    "variant": 5,
    "want": "d4ff1a6e49ee7d0aa350495f5908130dc94a7981"
  },
  {
    "raw": "96ba9064c1cc882661991f442cc6854e36ef333e52f7c3aa270ca1b81ba661462ec90edd90474f8ee4634624c5e24e6258662792",
    "variant": 5,
    "want": "06a6a07fb5aa177b72e4dd55189c4b9640449306"
  },
  {
    "raw": "612d8e332a17cf86b0056b4c625fd586d3a0c8ffb5835e1e6de4c77ceccd71b9f5a1c4482b7228ad73405029d4941e36a96c3d70",
    "variant": 5,
    "want": "45423d6a22c157d8be5c29ae66feb9db1a220b30"
  },
  {
    "raw": "f156a359418dbc0a539e7ed320cdb3e48f4d66140138de299c2f3561848423c07f5d8797c65555fa52c3f5e6e335a7e2c3707a90",
    "variant": 5,
    "want": "3abdc608d5d7a0a518b1b613b0657e66914e9867"
  },
  {
    "raw": "a467173f4c260f1128c7ca834c7011261d48a4480e3a14b42377a914ba4dcb2fdb67db63fffd5d84b58bc4dff95ab172eff26b50",
    "variant": 5,
    "want": "8e7e0d7e66a45c48fe583bb4f7e6bef5806d8b45"
  },
  {
    "raw": "059b83a6f2f63be157187dc9861bc849bb879fe1718e2865714c593abd98e1139f345777ec192e0f0a6e33c800aa8372432f946c",
    "variant": 5,
    "want": "af9a5da32d09ef5b071eeefaef1c6c53931dc023"
  },
  {
    "raw": "4e1329c58eb2872dd805a9ee637cb36dda1517828aeb0f2a29ec22df49e0ff77bb967323ce1b85fb20f259e8c68823643acce672",
    "variant": 5,
    "want": "f21861b524f282b26abba94c1c49b7481b4b22fa"
  },
  {
    "raw": "65f442580c9584fc251a08d8a37d400802b01bd91f733125e131579fe4d79fefca2e72240e73ed7bd819ca036a7ec2afacc57f66",
    "variant": 5,
    "want": "34a5fe29b39c685d6f003d3f9dfc1b901812c080"
  },
  {
    "raw": "fe62022e8c0a19e78677c8b82d39810ae7fc77d257173fa98325f1ec8bc1a9ee5a5658600f7eef9351e51718e6c27312b3431c69",
    "variant": 5,
    "want": "0348f30ade815e4f933bcc8b95c8f7d1c8a43ad1"
  },
  {
    "raw": "5750137d8dff54e1e65aa3d13d56fc491985c48e935526474287ae2222885272826e387ec178bae5093ab064ad09697dccc15150",
    "variant": 5,
    "want": "0f63a9d4a6fffcbaebb860a5ff788bf7d36ba3a8"
  },
  {
    "raw": "d2765c958b708b23e5ce789199c5a4bf32905f4ca1716897379d5136b4492acc4f3ae7af6b1352d62e0a9dc2fddec054a745ee6a",
    "variant": 5,
    "want": "934c4ee90b77490017da678f9096b18781971e4f"
  },
  {
    "raw": "44ff020611611a1c84d81e396a4b17aa1d684b44a5b9fc5ef9935b6bc540d18a03a096c19a0b799dfb321db2c893c1cfb2d6a310",
    "variant": 5,
    "want": "a6f65b45b229cfbe7bf02bb7d85f02489a032815"
  },
  {
    "raw": "d0895102c97af7f00a8a38a73e23705e7be5fd563dd567c98048facb3f6dba73b2937329f138a33c2646d2fe48e83edfc7431c69",
    "variant": 5,
    "want": "e4b6a7074bcab128f79bbf8758d2485982e4d911"
  },
  {
    "raw": "ca1019d3a11b41aa3d8d3189d02e5b72bcee9062b290dba9bd871da24ea04d2cc87c20f3d73a8d9ee15eb8638db1e91dd1431c69",
    "variant": 5,
    "want": "aaed0ca04ca1783d1588fd9fb10205df4342bb93"
  },
  {
    "raw": "f886b6b49d58758b6fcf7656f81fcaff5a93ca0d673556122f065ad5ab3fa80b13d7755355be2162c0d6b5b53bb2d024b5431c69",
    "variant": 5,
    "want": "57540395c653be160acb639c66c96dd08872d886"
  },
  {
    "raw": "e7ed4002bf3826b4ac29cb698f8e998405c226ffc8b11d2075fadf46b01f530af883d0ab374f26260c5c86d568ea29cd306b4566",
    "variant": 5,
    "want": "7010ec3202e5d19c099648a05771fab7912e3d70"
  },
  {
    "raw": "1a07c7180f2943068d4b0a1bbf6700f152ffc2acdd085a28646de36d41a1e5647fa1f750c85acd50fbd9ac5e526901a2bf431c69",
    "variant": 5,
    "want": "602eb37cbc3413efdcc739622e2a11924a1de9de"
  },
  {
    "raw": "28a646dcd63bdb3f4455aa6792493ca2f3296dc2fa31b9c12d50df9a41b18f6abc5546fc6a9359b1062f182fe6b7c44202f2fd72",
    "variant": 5,
    "want": "90f0e87993acf53e0893d1700ca7ec9f130e62cd"
  },
  {
    "raw": "e8d67406318402ff35e36bba019e160246862cd519bb6fb87f0aaf6a1080d34e27b17267d40b5b9773534178c6ef48f7d952bcd1",
    "variant": 5,
    "want": "df3925dd42123689e96202bd927efc9891a15ac7"
  },
  {
    "raw": "eedeb8f87400da0036d86572e1cd4672fcf32040cb7a6277be8cd7359ace871b0dec587a02223bd77637a90d2307e3af4a1b89fc",
    "variant": 5,
    "want": "e17502260cd8c312b378cd1c7ce409b6102d7c58"
  },
  {
    "raw": "e932f6d3f5ca3fa608a1aeeb935d14f2f561270fde47ad2c509fef2a8ba11399fefd4c1d8930533932d594596521333f9c3a6a6b",
    "variant": 5,
    "want": "9ce2b89e48b83a177b863de7e602b4de4ae44426"
  },
  {
    "raw": "aec0f37410e67d8484b622d3b2942479a00c42a1fd78bd049f2d7679d1890ecad32c470871a4cb916b5383b51fba5c93dba8bf67",
    "variant": 5,
    "want": "054cb5c95aa619727d41f8cfe0655f16d3c4e040"
  },
  {
    "raw": "4c55c117e380ec24f255a591f3d7390d9d275f98733dd891360ea5c33ac8947977380247bf883e43f7ae4b6b27f5ebfd4759166d",
    "variant": 5,
    "want": "9312c1cf4b9051222832ed7307da95a5d8aaa3d8"
  },
  {
    "raw": "c9f2500005f7191bbfa0a5dbe867421a0502e28f748838f655c87ce9990ae3ce350b9c1e0af00d38311767c7c22ecf3e01f4da88",
    "variant": 5,
    "want": "fd8a0e178e00056da1edbd0a74e6dcd890cd9737"
  },
  {
    "raw": "358c8edfbd977ba51cb3af01e60516b0d9e704525333f99277ca9015f2f18fdee0b76d96150fb4ec89203c991880872dc039fef3",
    "variant": 5,
    "want": "b164478e98b8e2d3a695477d8944798c8a9186cb"
  },
  {
    "raw": "813c91f9bb6552653016e52d7e8b6343ea7f49393fecb67443ae20c4271f1ab6559aee01a18921fdbcf0667614815e7ca6431c69",
    "variant": 5,
    "want": "0cca890b9a577bd936f491e146cce73dd3ba522b"
  },
  {
    "raw": "7f38b105be2c1e317b42c51719616e33c1abb34e8e7531bd93ef69ed9142cdd782312b2cf70d807dcbdb60b5cb7b59742c68811a",
    "variant": 5,
    "want": "85c6fcd19dd4a2538fd19505ae25643a9af740c5"
  },
  {
    "raw": "3c33928dd070664f4951ca07e6bc063c83f9861af4a4ca5ff12e532756af3b94428d7efdd5b60810f42d2422bd688cda8827bc6b",
    "variant": 5,
    "want": "3f08503ec1ffded85f07c9525e97a732594f6631"
  },
  {
    "raw": "a88c355da1d95403d89bfbaa7ad2b75f4ea4d16ccec33614d9606694bd867fc575affa796d1d72ac826d327f1e6387a2f942241c",
    "variant": 5,
    "want": "b418c8537044cfec4eef3d2e0299748dd378e979"
  },
  {
    "raw": "3112bc8575f20ea9f3b309473de3ab7a5851c321be2a1bd24e7bd521fdb11f5f3f6613bc5c869765e785f44686a6ec3c854a2b66",
    "variant": 5,
    "want": "ee9be87753408cef4a54467663ead88fd8ef9bf8"
  },
  {
    "raw": "10d2168e7b3218812b08d7747a0ea1dc8be33a42d7f70bd6aeaa6a6b65c526c33bef9085ef6de6fdcf449af425d296ab012b276f",
    "variant": 5,
    "want": "c337e608701a093627acfd6e3ca271a18ba98dac"
  },
  {
    "raw": "af1b21c4f644495dac72b99156965af9b9a1a176d5c8a80d09a774e0778ab5406bdc16ff1a482c82328f3b483335a45ede431c69",
    "variant": 5,
    "want": "cf0a4c5539b657e86a367ed9371a2ef81b81ce0f"
  },
  {
    "raw": "1336bfe5b8e0aea192cdb9dbc27a652e31c2a452b2f579bf5cace8d35045b1befce6142c8798397b3f6723f88a0ad3a15ae2e424",
    "variant": 5,
    "want": "7a275acb84f98b5c4498eb915e217783d3c63c1e"
  },
  {
    "raw": "59fb6ac89c41939377501a044a58176c078d77aa515471f7a32de9262cf46baf8433e22d60647702fe1d960576aef1d3f6a12ab1",
    "variant": 5,
    "want": "ca1296ad7550e712711afcb6cd99b42bd89346e0"
  },
  {
    "raw": "d0ae149b826dd9eccbbeaffdf134d9027ee333de06c0c2d2816557ea8a94aaa963a19ba2ceb9e28ac3bdaff718a7df439f8ab265",
    "variant": 5,
    "want": "28eac303ef393cbc4f9a8303ff673c3f9122b886"
  }
];

const HEADER_VECTORS = [
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460000&_rticket=1763460000138",
    "body": "-",
    "ts": "1763460000",
    "gorgon": "8404404e0800f6030cd5f47e8608297fb2ddb2c48bc2b0975826",
    "helios": "1XzNUi2r8kKRJQp9+56mJPL82zIHMvzd1XnT6Xd8B/srJo8r"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460000123",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460000",
    "gorgon": "8404004e0800b3e42f1f2a722d543b923da09c55ea6256937041",
    "helios": "AhIPa+9QUH5Hm3IP8fv16LbOaFXjl1vSLBMJYZNhyrlBeEGg"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460001&_rticket=1763460001144",
    "body": "-",
    "ts": "1763460001",
    "gorgon": "8404404e0800852e6f48f47e8608297fb2ddb2c48bc2b097d8e0",
    "helios": "1XzNUrgMYejk2RozoF2qEYt3mlQHMvzd1XnT6Xd8B/srJo8r"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460001128",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460001",
    "gorgon": "8404004e080055429b522a722d543b923da09c55ea625693f02e",
    "helios": "AhIPa0x+fsdpECp21cDYTIUXiFvjl1vSLBMJYZNhyrlBeEGg"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460002&_rticket=1763460002128",
    "body": "-",
    "ts": "1763460002",
    "gorgon": "8404404e08002593bc1cf47e8608297fb2ddb2c48bc2b09718e9",
    "helios": "1XzNUm3MZ1tsWiUNZCGVLm/AYxYHMvzd1XnT6Xd8B/srJo8r"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460002125",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460002",
    "gorgon": "8404004e080001b7603e2a722d543b923da09c55ea6256933008",
    "helios": "AhIPayt/we3w/EDyzGwRlthUNxHjl1vSLBMJYZNhyrlBeEGg"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460003&_rticket=1763460003126",
    "body": "-",
    "ts": "1763460003",
    "gorgon": "8404404e0800f0df30fff47e8608297fb2ddb2c48bc2b097984a",
    "helios": "1XzNUu08DYj5LgUsc2WcDg6ZmWkHMvzd1XnT6Xd8B/srJo8r"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460003125",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460003",
    "gorgon": "8404004e08009f78398e2a722d543b923da09c55ea625693b079",
    "helios": "AhIPa9c1r45vVWe3LCrnFUjT/OPjl1vSLBMJYZNhyrlBeEGg"
  }
];

const MEDUSA_VECTORS = [
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460000&_rticket=1763460000138",
    "body": "-",
    "ts": "1763460000",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460000000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":655280453,\"Pd\":-1533169987,\"Sts\":27,\"Lp\":\"2|520830913092|521433182354|2078052786776|1081701896\",\"Fl\":\"0|0|2523408538|2586339478|997724116|0|0|0|0|606600138\"}",
    "rnd": "{\"Message\":1327614909,\"Key\":1605379809,\"Packed\":1001584842}",
    "want": "pUMcaY0IU6PpNhEqn/ayRYIu0D/hJgABRIrq+LI7gWQLGIrRvAIIPwSXY9xA3M0E2DfldWKZ0dNtJpq3/O6lCC/rYMalYwB5VPLIpQWzunlq8h4lnmaPVTR1Z4bDYEHmDyCuPQMxfkZZTk1LQo4HAtS2KNlaqkq306h/To6qmH0vF0xyU5xSU3yy9LDS1OxcdFbP+rlIaYwlvSOUhRhHuWAbtwZ4qLo8FvEVQuWCX4uYf4Rj7/PKXrApRWNcF1+Z0IeLLAG+cHSX+sbqYif945ozQAgxYUXTPTERSltPJNcey7Ps3SMlj/dCFl48alFLxzUew6nBaS8w1SOC1EAonbrPltODKv+DUFOj1tx4aHEWADWj4E/ipj9E+bd8nMhjnMPBgqjnqlO5s6pUJR3/JcvUwwqmS8ImnnULgtllXlDWfxUvM/89fJNrJzLfLkzYatioYaVYH0lOyJREvSCdRFo1grn2+suaRJtZcekR7OkV2EFbpLgUkZO/T7LS9hsoCSsbq+lT5v+z53K0hBBa9MET+tX2f86CL8RXNbUPXDO1rUzxEOfEehm0rKMI0UWnOqYU0aaY6GUcE//7ffq4L55UFtGkEAkyGFlQsP0KMQhZu7zW5fDkvB60mOKxxPBDOZbIJ8zvTgzn0jPUJgX8NlnxlSx8stNMH0/hDrl5WrqsAdqBTSyJUcOx4dX094SBvR9mZOQRelU77oHBKf37IzFcTacrwBdjx3ddfXYdCzOMqihPLQSSfy9C8LIRRVVxS8j0uFnGwNmJTv8+Ynx8qQ6JpGe24PLk1nHFc8kVjRe6hnDaB/7hZu06VJJHq0aq49tDNiIK6UPB8Wjif/eS41nrUIIA5IHpPhmkK4JdiUePTkfvEvt/2EWLL/HRLPCTNOnqtyWadxrPUlM9IV+M0mVh1PgDiJBMcFyMl0ekhWpJywqjA+Z+9L1WYe+n+7LvR0lvbCf3WKQXOr+HHYGJQxnkLl306VKNonfTG9E0QQIYPLxqnpgQvNIZ/3QAeUudj8iYZIqyJJaHH1IciJLmZK1+mSnrnAZsR4VRjml9CepK80iHPtWPYcU8rVJ/zZOExHNFhA5lL+JE9kLY9xbixCfEeuQq145bfxX/+n8V//KwXw=="
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460000123",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460000",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460000000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":655280453,\"Pd\":-1533169987,\"Sts\":27,\"Lp\":\"2|520830913092|520830913496|2078052786776|1081701888\",\"Fl\":\"0|0|2523408538|2586339478|997724116|0|0|0|0|128\"}",
    "rnd": "{\"Message\":593892428,\"Key\":1766845771,\"Packed\":594242347}",
    "want": "pUMcaY0IU6PpNhEqn/ayRYIu0D9L7QABhMorY3sngegLGIgR4YFibk1VRSVB64KWQv5NeyMM9+ci3qxvrac5V3Fx+oJuDjVnrhiEXB07KZU62wcAI2XJQCpXyC6o38auWTPBal0BKj9HHJ7ux9CfpQy+YBuvUv8CuZcDaya9O93D12ZgcuBJvUgKD0UXzBQyHfq1efCGULF39Opqa60gmc0k3WPhnCe3bpinPT32c4rItYIKuRcoL+wxoo/VBjzv8E99XNjHm7vG+E5DyNw0cuJoEJ9WwhpA7vXkkvmtGCwM64FhCo3OmnEV2ZkmlOn1UvZH9JTgxGjWambVDGb442Ui9Pgzg5vQK5cf9bxaVodPaM+ZRnJkZ7u1N28hs+chcaVh/qKAVHBOFLzNRIDrol8cPMG8SxWIfPN+LRS+9HEVURcbMZoVA4iZrPmhlUzxv9uYXBP9swk0nmxdIvwN4X9c7azgAh/ZhktNK+Yq7EzsJS82KZyjiiRyIQcQMipI7+s3gDkFWGwRQkEfdoPh5LDffyar4NkLhBXh0qgfGIEPDou6RCsC+LhyeNZ0QhHKnW2oeFybn9tN/IjwSV2eEwlptB8b6n56v9jSjg2lV3uYc/suFIT/Khkj4VaCXjqmdPKYijqQLOO6YtvbkzCzAS3waVHq3aNKc75HdaEp03aH7XJyHVITsUraNM92bJVF8kRgOCMYenYmpl1vuaK4LN6jIk34saK7QAj/vc+5sKfx3FSmNii98I+7xCniWPLK7W3YtyZ1F6wmcqNbuH7dl8Z2S0iNXB/s5wTvfbJhzG1QqBdAoQXBc43o4lm8vnztv2f6SZWy0NCSIyFTqMdxyJnhoBXnD54ZhL0f5Oazdbrs680AAg2x8FqMfPxRJ9tzkumcHxW+Ad/n30+jLJ/Oo9S445OkzHD1EfugY3MwhDc6SE8NOKMy4AG7WhdwbI9B4ZBXioZLK0YBieRxZHnWtZvb1UJ0tXPlSl2KBo0xTCxpEI4jbdES3wMR3/cptl8m2p6dEt3OC/EzeWV9VwNiDfrYkMgKIKM/PrnpycLkc3Kg9yPaXNs1td9/1uNRr03rPbUvCdpEc/n6+g94/cVO9o4d//2H2//9h9NPaQ=="
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460001&_rticket=1763460001144",
    "body": "-",
    "ts": "1763460001",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460001000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":4083905108,\"Pd\":399276915,\"Sts\":27,\"Lp\":\"2|520830913092|521433182338|2078052788144|1081701896\",\"Fl\":\"0|0|2523409778|1915578518|124225872|0|0|0|0|606600154\"}",
    "rnd": "{\"Message\":1327614909,\"Key\":1605379809,\"Packed\":1001584842}",
    "want": "pEMcaYwIU6PoNhEqnvayRYMu0D/hJgAB6Irq8KI7AVIBGPmCpIjVXKgkMqd7XwXe11i+uuRt9e+4JU3J7fPtJjfYwAZiJkj7CWloOWA70qf07Vo861/Ko1elw/gNgylDuyVRBObSpXxxADkgPMFqI3G3xPxekJ5McHUQXAxLKERmgeGPMoNIej6I4hHsRVT+0hSYXAg4492q67AMIzlhnGRc0fDOuhla+LQ8Sr/f4jZmZlxwPoGJMQsWeqFOQm9kzrMtPmIcVygLXWyXPqU0JPzCLN86d02G7gUCzSe0pgt6a3DQzjz9RdkKVEYPeJ8QSh/BIFCiWtRMiO+EoRa+Xk8uDWy4w7R9eG+osf0XfaMuPO16Vwx2QL0pEcie6UC5M2cMU2qpm69uhkl/nu7uuT8YGGtHJBmIkYSWHLeDRrmw+h4PJKDXfTCInM2qE2nNJLCsavigbEm4YG7ot8O5hyliyFF6AZGWY4Gpz22cBTj1AW6YiJ9A3xTiJVcmyVcwhEDer41zgj9QR5EIB68pEd7BcNAhwwdbmTez5kbks5Ywa+b9zwIr0zRZ39TBdabfWYqVyqQiMg4Q2aRkK+rrhu0ZqsKhMh6v4Py0cU7RPcxiKSLTtmA+2WovEVS6ZeVPbT9Ieb8tpJq4jRvFh/zTd7uoOGskrIpzWFUPVBwZJeKU54RSKFNYy9lkUK7fdpzBpojC95UMQrqddSK4ArpBonqOLdVZhtKM/LxPJ5dP5wE4Pllr/Ka14zdp0JcaP4iyoVPzK8WU/9ELreM6L+3CzG5mOvvl2esGybT1PvKMG8/ve0MlClCSRCIZA85XWOgjAFA5kRQfUrbGOdRMf05eAZvQ9osvgfh8BCKyp/V1RAJfihASta53yMzIrSHVZj5dkg2ryJ6DQtBZTDRRYTzbiWjLvRLFDVoh3vBGmoBPu8sOKyc3WLO5Buuw5MX0mOS9JhiAtFKT1MNM3dAWjRYqS3nwgYVM4NTCU5SjDsmDTkquWT9CYDfK2EGQHf1MI2Ji6iG8qcCydSJWfHwN3U5mFj9RFgmVB/LLbRkaLrbK5qMG/dsEq/plBLId0aFFOdZ6FheDD23aDGRR6CYxYXOo32Fi5WW3ut36fxX/+n8V97Bf"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460001128",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460001",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460001000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":4083905108,\"Pd\":399276915,\"Sts\":27,\"Lp\":\"2|520830913092|520830913496|2078052788144|1081701888\",\"Fl\":\"0|0|2523409778|1915578518|124225872|0|0|0|0|128\"}",
    "rnd": "{\"Message\":593892428,\"Key\":1766845771,\"Packed\":594242347}",
    "want": "pEMcaYwIU6PoNhEqnvayRYMu0D9L7QAB84oLa3sngbkHWFfOnx6tdOk54RIt6hck6RBMu4X2p8RKw10bDN2ENbjcz4NIBQbicyY6PKn9KkpWtlPoMdrnTzDR9IbIM5DxZCR1URF/5BZVYE5rKrsYITfumfroCGcRKacwjS0YvEEnD2eetSMBNnwpaov/8u8UXCUrquD4062UzECfTIRvvnxMDbvjAoHG6TRvyQOA933r6kUtLkHmqhMOo/ZurSgp41CVVXnIgWsn5Mz0ortIcR7Fk8rAvELRqgF99QoA1/5ZWOv5GZqkvYL6tUG1I9TKru8BwWYnNaO4R+DxtizdhSC3PiciMT5uk7XCd3ppQPkmpuAhkVcRJgOy1pJuL0e3ZJia2/MsQSPAsgrdMwifnmui/GqgA0L9BbTO/vvxlr4Iw/8ReN3nVvWimRbwN49KJq+BF2Ei4llmvxbgeK5k48eYgqwUpg/6jhW2PT6BCAXDGCx0Od2Yl9YT3Y6Z9JqMuBbg5GKw3dRSM4yxz9tZzmjgz+s0UtQSSI8AVHwAHZnLU6xpOogUklOEI1W8hP5opMX1ZTB+TafBp9+SAmaP1z+XKKJr7we1t9SrftJIdHDs6uKAS9ONF2PGFcNjoeVSbW1yUY8F3PbDvT0Omjb5Vuysyf9+lFx7QgVIi1SXiFF0Vlm7SywXKItO0HM20blwfhR/D/qG5P/9wpjyEXsSlrC1zfs5Crmdm//0tYHQOFufUFMFLVdAcQd9e2HnO+XQL24Huni5El+jDk8fzwI0C/oIfbwZbyt9ZvqYh82XlwbBzISPSxxy8GMfgsLB8xgEnRxefokOMGSWtJgYep3UPJy+Riipa2qdVbznL0FEoMTxPpc2+AuOBBmhS23s8kLtHwiOU+qQSRcGeJZIqAGyKarWu9BYjDJF/YZyZbQ2HXNx0d2QyrYMuFOGgk/lCEynCCc+ELqhP6I0SDzqbT90X6vzZ4V/UMX0OUkf1hZCTVKxLjf1cGGhES6fKN/31pG35fVJFysC5KtTtacV1f8AW2drTw9zJ4r5/G+YioqEg3CvJB7Nhe7zXFBi0mu2/VdCS6ndYmgYIlMXRyT8gp1FSkDb//2H2//9j09p"
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460002&_rticket=1763460002128",
    "body": "-",
    "ts": "1763460002",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460002000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":4237714359,\"Pd\":1431201792,\"Sts\":27,\"Lp\":\"2|520830913092|521433182386|2078052793224|1081701896\",\"Fl\":\"0|0|2523410762|1244752022|535117877|0|0|0|0|606600170\"}",
    "rnd": "{\"Message\":1327614909,\"Key\":1605379809,\"Packed\":1001584842}",
    "want": "p0McaY8IU6PrNhEqnfayRYAu0D/hJgABu4rq8LI/geMLWLHKbAVQ/sKiKipeevoF/kEPJML1kmt4+EAmvnMXfINSYt6bnqVPDhKVJxY1KWW0JuWGCDG/P1cQTyv2LsywxhDId0fVbTqrZWiPUdZkSagUMq4r8u+kcESFDUIBAdo4gOSavJ+D2PErTcSoD214J5RJIxmYjt06UNuPOtFXuvrcTodeHyBt8se6DAJzQ56dSGF4aLQbq0jZWDphGTbc0px8XcmvAOIzbdbRW09nFVbBmLQ8XbsY6Qx2q6m5oSGUbS5bxRxkrr6nw2TeA6R92j8ylAd73ji+8qtvMyhop6r9NDUaDHW5Hq93zCD9SOuiL/jgucaHBpGRAQPRXTP9H00oT2+aCOOeev+1nyvAlhGRp2rBEDMOTuuvRYP8aHidXT9cXqOIhaHDVMETxUd1AjZ3ydFDGxKQ9bs+tWaXWqD8ttN5oJpukhkb4aPzsT1o5+Wh12lH+jcPLikt/PBxFAod5JHPem+rt8gRFyM8NvkU+tLOteC9wEyAM95Sb4VtvZRH7V7qgoRQZhFnGGoFQjvwc6dOX4rohX91ics9EOqAZC4JlLKT/N9Ast0FKTvIyNbU00crUTo6yJLC77goKhe1TYK3MofHbOYInZynd44OPzbGeUONYf0yZquR7z81MsoU0V1+/4MVBJ6TA4JN5RHOLyZeTi88/BBTLrtckA88LEyVnF+VuLoCNNkpF+c+47BwTFyzTkVCmuFnhQnTKmGauL/x015aV+SPgsqpjQLN8hHLReiZC9IFkJbOrDO6qhHlXz2ni0jKtlXX0C32aEM4ZbXZmi1Dh6Va/WvolLhR5JmsrC/kiNGoA99f+trSwfbpTQODx7l3vBFqb4R0H9cOX01o7bc2K+13GWdFt3fnyosRCooe7Gq5BA55VCMyafbmBZPX1APDd8yQJS/FmeF4fJwaQ4Y7uY+DbQYFpspX4ef5CFri0UvdV0nEToqjeSPT9CAjjXQdIYa5gl34skRCKlvrPi/kLAzOUve/0WrK8dznIOQv/b89VKNlj9YVJSvmyMO1rpFhk15/zZOExHNFhA5lL+JE9kLY9xbixCfEeuQq145QfxX/+n8V//KwXw=="
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460002125",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460002",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460002000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":4237714359,\"Pd\":1431201792,\"Sts\":27,\"Lp\":\"2|520830913092|520830913496|2078052793224|1081701888\",\"Fl\":\"0|0|2523410762|1244752022|535117877|0|0|0|0|128\"}",
    "rnd": "{\"Message\":593892428,\"Key\":1766845771,\"Packed\":594242347}",
    "want": "p0McaY8IU6PrNhEqnfayRYAu0D9L7QABAoora2sjAYEEWL8mZsot2RQ65DcwZn/uBnR/UUzdhh1nBi7DWjg49sJFKSGS8vaX+YSU8QBOkQXXLhQFHo8p5yaECxzGPu86mttHPilW9HgnHPw1e9zjWDYcDsPnpCD0v/tILPmc1bGG0THR6InIWufaOzygxHFxP624GxIgarv9sUdDePhjT9+H7EYMDhD52Tk0yUnVhgQjKLsG0ECN86Cfkqg8bj7BEgyk3kUVsoQXDZF5dPfZwC0Mq68SDLDTGd97sCMRl+4Ig+cDk9d1DWUIJmWm4Hp9KJV5YhJuMlWMn3BaCu0Gl0mHxNYy6ektd16QeBEwsCTp9EBpMgEDD1lKqqby5Iwjinj2J/mjMiDuwbJod6S/LB+seVuvSRCiIP/KhBUf+qCVAg04IiPrP7N8qL6HZ7Ws6qzUpwj6juV2sF++QEqaN7okaxCHpYvYEuzECIh4rPiJWnFDPMF8q1IgwbY9iozVbXBlaYQDI7EyELRiCLXyZrV1LR48RG3CZk0BDbaukwzovPGfxxJGIYWiPcybJwP/Jm03hJRhECELcC5BIrfg+oBKFHuYWnw6vxjUfoT5LhSUjhhkW7Sn+DcMtotHu0gSw9tgNLeiCLDEQNChVfwbAL1z5bZRp+mifr5IDWG3501yeSNsvk2IcNkHSQl7RvFAhuDR0d9WvAoLe6aTBTvI+IjdZ+kSQtMBZJ+vgHa7SWp4XzMStJbWAe+ptFw3uSB7Tg9sMqb0m0udCPfXcLQzqvmyrqMxEMkWnqWr/uokLj9g+51jNtiwJQ4iN63M6dZrJTWePFrRvNzmvImnl2p93cUWeyaVg0gzA5+NHqNHF320UChydCgqSR7R0j7uk9AZNIcJxkfzPoj2YU+ypEroLFYyNZ6jcZ4fkK2TgJEG63r35XVjYd/uipb945ybSpWrsGDhryW7Dacsgf+h+UXQiXDRP2UifWeNFU9RKieYq7QMo4xuBd/KH00jiBuVjzJkm1YbGhDe8Ra2tIryznm2776VNr4GUycRRTnpycLkc3Kg9yPaXNs1td9/1uNRr03rPbUvCdpEc/n6+g94/cVO9o5t//2H2//9h9NPaQ=="
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v?query=abc&aid=8662&device_id=1234567890123456&iid=1234567890123457&version_code=74332&version_name=7.4.3.32&ts=1763460003&_rticket=1763460003126",
    "body": "-",
    "ts": "1763460003",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460003000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":3565659216,\"Pd\":77815692,\"Sts\":27,\"Lp\":\"2|520830913092|521433182370|2078052794336|1081701896\",\"Fl\":\"0|0|2523411746|573925526|2539686290|0|0|0|0|606600186\"}",
    "rnd": "{\"Message\":1327614909,\"Key\":1605379809,\"Packed\":1001584842}",
    "want": "pkMcaY4IU6PqNhEqnPayRYEu0D/hJgABborq8KI/gcwBGLfs2UR90ltmVoahK3/k804JEXu3efAi5fN0zag03LUN7sOpvmBLGghQ2WgaIBIZQgreS/2ccBEv0SvGIdYfO1R7rMpS/iPduXuhVRacTLbp7UfP9iHUP/DzEcbHqdXmNedLKRquF1UP8U9GQ0JWYdnd4rO/6fs+gfL0vb3gU2MIUjAvcmqzxVoHZDSo7T4sa+sPc3lYSBxGiOfJvQ67ntVP/t2sLpY4J403zR9l9UwxAlp3a10fLTPRibPVWo49zYGEqjZyIFdadu8X3IEB6kTZ8UFW32s6n2e1l/HYhzTvOUXiMfakjzoUgZ9RXvtTtFYua5BlRbsdjdmVj2uPWh/nZfcy13fb4vw3jiezG2CB9ILTnrsyOboca4HYSRf3u1DDl3hvcde6Z33jCHtFWdKJYIwIhrc++z/qkfXlXjwSX3z716WYAIVv/LkIdlZ4VloPH5fqk8cBzDZN8LJlhHR8ryx/RhxysAsInmKt92pH80t/twG253A4+D4YX9zZb3wsqGsKIhYapFOxai2jPJzFs2jPEm10Vn8gJdc7xlC1aUk7YjGHI8vJgPFcjcXVrPqTi8iN7WOS5CklvY3VHhvbyMYUaTx/2IkFEIHAUahT8a+6Ba48WZM7jhG6LthFYloi1pU/r7xihBN51wznCBr7sfksrCzc5HJKQtf5YCvDte3nagRXT/mzhvlcntpe6xJfldrOXeRkFp0F3K8rTazTtB7GB+VNihSv9VfSt4q5qw3kzq8Wkp/03vMlVCscmShhFP32w8Wgau+wR7TLFImA5HdIVvq/p9qDAOnjTHXpZjddv+SLMLlRJlmO/DvRtkCtH0vt/viaEBtgTejI6cBX4xW2Yfd+l7Iz/bgTwmJH5M1GRJdtGU//BU3irgZ4Vc/+padX+RVijEu/0PBUW/cEPZvh+bq8wcOP0Pbi7ykk2SHilWMHVuWwgSqX9IBU0ihjmrwvYCZM++JTb4l4k0FWiSWeI7JYibAfN+lyNR4CzXXJT/lgt6BrZRrd3/4K60qybYTbn9u8ucKuj9KKB3CMKSzz4AT4hlCl97ySc5mdbQx8Rv/6fxX/+n8dsF8="
  },
  {
    "url": "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1?aid=8662&device_id=1234567890123456&iid=1234567890123457&version_name=7.4.3.32&device_platform=android&_rticket=1763460003125",
    "body": "7b2264725f7363656e65223a22706c61796572222c226d697865645f766964656f5f69645f6d6170223a7b2231303034223a5b2237343231303532363138383439363637225d7d7d",
    "ts": "1763460003",
    "device": "1234567890123456",
    "env": "{\"PID\":4321,\"PPID\":1234,\"LaunchMillis\":1763460003000,\"Clock18\":766353820,\"Clock19\":16,\"Clock20\":-1072050540,\"Channel\":\"xiaomi_8662_64\",\"UnH\":2398682137,\"Fkd\":3565659216,\"Pd\":77815692,\"Sts\":27,\"Lp\":\"2|520830913092|520830913496|2078052794336|1081701888\",\"Fl\":\"0|0|2523411746|573925526|2539686290|0|0|0|0|128\"}",
    "rnd": "{\"Message\":593892428,\"Key\":1766845771,\"Packed\":594242347}",
    "want": "pkMcaY4IU6PqNhEqnPayRYEu0D9L7QABr4orY2snAXkDGHTFgeyv81UaKL+6vAVlws1IFg8MXbCgweYBdp2XbuX2bUyngMwyLI+X8hmDTjKr+JDJpgy78AvuSm4W6C/ULpr65nDuTOWg8TlLLWoCG49c6euz4Gj0hGg2L4HG6YB44wPBGBQyB7i3fm2HJmb1fqogeB7szNLHDK083oQXmMJQmArciet7M8ryhwdz0wKuTCv57Rp6sKy6kJpd0bV2BWtfp7dNqKCSSSCnPwXngat7rLEBnKWVtHbNYhWQ2wl5LX1+tHM5wV0HCOqenpca/a7Clj7ZLRxf+FTdaP+Gj4qrGWoelig6Hbwe4XlOja1FArxmzP+E470DiuIyvIhdd1u2fOEawXDZquzj56lBzoiM/1F3h7iv4ti/AD7A28STFEWKbQl758eFfVX1WfBG5LQAF+M3s8FwZvl34hYcyc3jnEgWU6nFGsGrmCeXRFC2+RE9bUe/Mcc4mpp5zmwQYVU+0KKrQtT8R0pK1XERMzzsZLMaGruQRGjEEJnSYQmQeJFmqjJWL6//I5nZ6qnhPok2LtpYBcYBgaGCw3kzXATWgrV6DSYb7rHAiQXgY5HxJLb1t07C+9A+QCCSjkpzyGCOsu/kdBN3Pnq0iQUWNwHho2jnrjFr6lGNyAB7JGFSVgRQvHs90WGh+jiBpPrwNtemhYLKCV3O/FnrmzWdxb4buec2b6B7Rnpo3VUP9X1uBAE6pcVbOrlST6IsoeFrjQM1B8SQ4LKdkzo4yN7OqQZMRDgFCiNBjOCdhC2W+H2+zaCuXUrJZi/qHrIt5dOx9vOJYKFoPGe5zz9JXFz/JYJWROHmWSlUWWpKvXk2/HUbF+fThEw/Q3eWT2ELSuBISZlpEZVV28cREemZVFuAms9rVHZgrRE4/YZhJPfIpk4WQplYz6YIPRRTmDAMbZ/UqMyRFKlDN77u/7hIeuNjMcTdNf3V8rAEBcakAZVwWParXjr/+x7EJ9HNZZ0jsnoE11c+svs+K/0yBY7tOUL+1B0fuFRSmzFm2zqwjatpIH2HvRC7p+OfONt6CB16rIrcyC/XxP03phW7cqUOvZTet4fb//2H2//1T2k="
  }
];

const GOLDEN_CASES = [
  {
    "name": "basic",
    "path": "/reading/bookapi/search/tab/v",
    "pairs": [
      [
        "aid",
        "8662"
      ],
      [
        "query",
        "abc"
      ]
    ],
    "nowMillis": 1763460000000,
    "deviceId": "1234567890123456",
    "versionName": "7.4.3.32",
    "bodyHex": "",
    "entropy": {
      "EnvLaunch": 100,
      "EnvPID": 10001,
      "NowSecs": 1700000000,
      "MessageRandom": 268435456,
      "Random": 536870912,
      "PackedRandom": 805306368,
      "GorgonRandom": 4096,
      "HeliosRandom": 1073741824
    },
    "fixedEnv": {
      "PID": 12345,
      "PPID": 678,
      "LaunchMillis": 1763459000000,
      "Clock18": 766353820,
      "Clock19": 16,
      "Clock20": -1072050540,
      "Channel": "xiaomi_8662_64",
      "UnH": 2398682137,
      "Fkd": 1963693275,
      "Pd": 1442983616,
      "Sts": 27,
      "Lp": "2|520830913092|521433182354|2078052786776|1081701896",
      "Fl": "0|0|2523408538|2586339478|997724116|0|0|0|0|606600138",
      "Status": 369,
      "Device": null
    },
    "counter": null,
    "query": "aid=8662&query=abc&ts=1763460000&_rticket=1763460000017",
    "headers": {
      "Accept": "application/json; charset=utf-8,application/x-protobuf",
      "passport-sdk-version": "50561",
      "sdk-version": "2",
      "x-argus": "oEMcaQ==",
      "x-gorgon": "840400100800428e65e42cd772e51d952be16391a55fcc7916d9",
      "x-helios": "AAAAQMEGks5r1+c6Qv40OS4AyplwvGRogoLqTfhaFwfjAgm/",
      "x-khronos": "1763460000",
      "x-ladon": "aRxDoA==",
      "x-medusa": "pUMcaY0IU6PpNhEqn/ayRYIu0D8AAAABroogCBA0AbYFGK8UiO6BaR4pjj+gpBjIsigpCUz4XtPknx8tsJlMS6ZYulbph+fN75vup1kVH4dm1NJ30pYmT906ive5VmLJSwcNdZAXFlPNHXtW6Lbr5SEcwKj7YjwPDxBw6T4ER3AF7yYcaAGY6VORx8camfDi/wkD97pi+WNuo4bd1AM85Six6Q2oTZJTFUg0UuTvc8jNXgXHaRxjvZqbVgm8wUrUUmYYtUT15v81AK/2TINTbRynp0coNkYhvFWu21xGY8cyHuT2WKGBr7JXJxOWThAA3NiojR7aBi1eIXubDRp0SAiZDhJ9YBw8nmKX7/V3f1KkMmBTwqtRaocxexR9YKnRDJ5umodp4RTfqMUFZ8UzRamQDNYAoYF8HtrB6gWgeqwfVcKp+0dC0ceHHn6BeS6kfGwi/YOmTWSdty1IjRgOCq11S6JKW95F7dW+iDZs75VW/S7w+tYsfgrK3K+4lCYUFxsKf8Xc07wjJQ2pKHEyDH8weSZZx00xvaxxWSyx3/+CjGNfCw0dWX7vWI/UIhm060A10mzAAYK+r2/796tA5NE9GYagHVr6BFNbgeBmA1lJIuMtzmIG66VtZNWSE1TraLLrmkAXlek8jPvYYjLyK2Y7qHfgm8S46kwV3CUKMnugzbiIbornYrdmjltxMuJH60g85LvGUQIAoqVQPFj2ARx6W8Jw7ArJ4OnXtH5nq3AtGnLXyrjL+jSG7gYbj8J4yvsQ8LK4pwjsX+PWUoiG0Q0b7RSq5tyb2EMX2bltPboGinjfnwi2pgem/5HTRgWpZLF3jqSzXe1BXNtBLZBSX3w3Jaoj9XszrI9T+a+1M8IQB2u4ha6zys7BFxnEXmo+3Z6gMQCB3rkIVvGzf8m6dmIaS8JY6ZUr1RjIrLgoYWtRB0Tqg/D2qd0oPcsH+Ebs/4NDGmlo5UupAznRpUTajnUrJXiUqrvTMFE7wwdnGgN1bA5dKTs445gx5G9RClto5efx06XtJWRBdpHNTs3ryutDqCvcCCXq0y2vs49AUOqTK0ccAZdhLEP8ISYfPv+QEYD2sXTT7i0MuB+t9Mu2hnjNXdZUoeNzbt/////f///3ACA=",
      "x-ss-req-ticket": "1763460000017",
      "x-tt-dt": "",
      "x-tt-request-tag": "t=0;n=0",
      "x-vc-bdturing-sdk-version": "3.7.2.cn",
      "x-xs-from-web": "0"
    }
  },
  {
    "name": "device",
    "path": "/reading/bookapi/search/tab/v",
    "pairs": [
      [
        "device_platform",
        "android"
      ],
      [
        "device_type",
        "23127PN0CC"
      ],
      [
        "device_brand",
        "Xiaomi"
      ],
      [
        "os_version",
        "14"
      ],
      [
        "version_name",
        "7.4.3.32"
      ],
      [
        "device_id",
        "1234567890123456"
      ],
      [
        "aid",
        "8662"
      ]
    ],
    "nowMillis": 1763460000037,
    "deviceId": "1234567890123456",
    "versionName": "7.4.3.32",
    "bodyHex": "",
    "entropy": {
      "EnvLaunch": 100,
      "EnvPID": 10001,
      "NowSecs": 1700000000,
      "MessageRandom": 268443375,
      "Random": 536975641,
      "PackedRandom": 820792231,
      "GorgonRandom": 4099,
      "HeliosRandom": 1073752941
    },
    "fixedEnv": {
      "PID": 12345,
      "PPID": 678,
      "LaunchMillis": 1763459000000,
      "Clock18": 766353820,
      "Clock19": 16,
      "Clock20": -1072050540,
      "Channel": "xiaomi_8662_64",
      "UnH": 2398682137,
      "Fkd": 1963693275,
      "Pd": 1442983616,
      "Sts": 27,
      "Lp": "2|520830913092|521433182354|2078052786776|1081701896",
      "Fl": "0|0|2523408538|2586339478|997724116|0|0|0|0|606600138",
      "Status": 369,
      "Device": null
    },
    "counter": 42,
    "query": "device_platform=android&device_type=23127PN0CC&device_brand=Xiaomi&os_version=14&version_name=7.4.3.32&device_id=1234567890123456&aid=8662&ts=1763460000&_rticket=1763460000037",
    "headers": {
      "Accept": "application/json; charset=utf-8,application/x-protobuf",
      "passport-sdk-version": "50561",
      "sdk-version": "2",
      "x-argus": "oEMcaQ==",
      "x-gorgon": "8404031004054bb7e4fa08656ee6bfe7f9cb1ba0cec762e38a77",
      "x-helios": "bSsAQMu2844Gw/AsogLq1Sz4NL1zKwKHciQ4mHm0iGVDv6bw",
      "x-khronos": "1763460000",
      "x-ladon": "aRxDoA==",
      "x-medusa": "pUMcaY0IU6PpNhEqn/ayRYIu0D8ZmQABr4qnS/w0gagLWI9nkGsceSxanfCrOFx5xaCuanbKbInkpGlTyF6jQnzFkvJFOCUfBmbJZuRx2iRz35BuODCgYFSH41gdH88SfIm1VqV1SRPtn63tb3MCxhLSrdRAG88MQWQP60VSqfBIkygmoI+lVQHLRdNA0T5JDIJtvGQ5eFdesLfBaYSgRGNyDBcpW3y3HbtOzwRGeeD9Ag3V68SfcvRVRGlTyYenxGqSCyvXaIcHiwJnp+7/9EyQlReVR2POeEis0XYnC8r4WVbe+SQP95pj/DzgNMwVWBamJqOk7Eav5DK89v+SewE0YGqPbiFQOOuJ4ECNbeqaWscgo1fSf13tUJzoth81t1TTJ6yGatluoctsgwgMpunHmEbLcM7X3oBiTqNrPEkO/OMLWF0F071VZlflkychialTvYM991REjX9hhVESXO3A8fP8iHDcfl+iUkRDb9JIPr80Qao7AqO1xH1cLg0V7YKl794Mg4a2Lcn3LQX8p43PrT1XhVFYMChNKpVWET9Utsk3ZNXGJH4Gbg2d5ayPQ80qbl27euvM9jf+hNtD1XTzrhy69OTKfdIYL0jQk6BpmG/NrorY3zBy4Ojiz4PBF6qXSeIdd5U7roTFyU5L9R/1JYtJ+piJqKwSRmk2Fv2IV8z+gusOiBvvKDjvSt6sAzQ8j0JPT8ls0Y1637lEdPvu7sqE7opz3mZiLopWQHmjt2aQQxmGHX8FLsAEmVHJBmCYyW/Hmf/No2+vru18zFXtKz99/Xa6ufWEFihyupNabJwyIYeFxYGJ9K0DjmaEpGl5aw9ILPWUHjPvIa0psy6+bu3+SSUvWKPChIv1WT3+nY0aMOKKz4aArRRKW1OyPxYgxH9SXATlAokbEvN/6wxPwTtfQm2ysxODkyOO9bWL/7TXRnkNUgd8OydRHCPHVCqJfN26qlbosvW6PO0ipoEucwgsn6jTV1+ynsEk8pS/0nVE0maq70SVZuQk25+wuyZV0CixXnL10HG0t4e9C9Rs5hAPeInIO5GT5mkIRgYLWh7KrL0xEJZT7ltLhxI3YZCG//fe///32/sBIA==",
      "x-ss-req-ticket": "1763460000037",
      "x-tt-dt": "",
      "x-tt-request-tag": "t=0;n=0",
      "x-vc-bdturing-sdk-version": "3.7.2.cn",
      "x-xs-from-web": "0"
    }
  },
  {
    "name": "device-post",
    "path": "/novel/player/video_detail/v1/",
    "pairs": [
      [
        "device_platform",
        "android"
      ],
      [
        "device_type",
        "23127PN0CC"
      ],
      [
        "device_brand",
        "Xiaomi"
      ],
      [
        "os_version",
        "14"
      ],
      [
        "version_name",
        "7.4.3.32"
      ],
      [
        "device_id",
        "1234567890123456"
      ],
      [
        "aid",
        "8662"
      ]
    ],
    "nowMillis": 1763460000074,
    "deviceId": "1234567890123456",
    "versionName": "7.4.3.32",
    "bodyHex": "{\"series_id\":\"1\",\"text\":\"中文\"}",
    "entropy": {
      "EnvLaunch": 100,
      "EnvPID": 10001,
      "NowSecs": 1700000000,
      "MessageRandom": 268451294,
      "Random": 537080370,
      "PackedRandom": 836278094,
      "GorgonRandom": 4102,
      "HeliosRandom": 1073764058
    },
    "fixedEnv": {
      "PID": 12345,
      "PPID": 678,
      "LaunchMillis": 1763459000000,
      "Clock18": 766353820,
      "Clock19": 16,
      "Clock20": -1072050540,
      "Channel": "xiaomi_8662_64",
      "UnH": 2398682137,
      "Fkd": 1963693275,
      "Pd": 1442983616,
      "Sts": 27,
      "Lp": "2|520830913092|521433182354|2078052786776|1081701896",
      "Fl": "0|0|2523408538|2586339478|997724116|0|0|0|0|606600138",
      "Status": 369,
      "Device": null
    },
    "counter": 43,
    "query": "device_platform=android&device_type=23127PN0CC&device_brand=Xiaomi&os_version=14&version_name=7.4.3.32&device_id=1234567890123456&aid=8662&ts=1763460000&_rticket=1763460000080",
    "headers": {
      "Accept": "application/json; charset=utf-8,application/x-protobuf",
      "Content-Type": "application/json; charset=UTF-8",
      "passport-sdk-version": "50561",
      "sdk-version": "2",
      "x-argus": "oEMcaQ==",
      "x-gorgon": "840406100405277f7a7592c5797a9be5ca36be24587af99f9a40",
      "x-helios": "2lYAQHC4zSfOwr5ejXNeF9bHl6xLwd2GchHdPJfd2sr5tH48",
      "x-khronos": "1763460000",
      "x-ladon": "aRxDoA==",
      "x-medusa": "pUMcaY0IU6PpNhEqn/ayRYIu0D8yMgABPopul8g1gTYFGJXfOM53J4L3gLqNuMjLEi4TpR76DquKnNp7uksMJ5ULRX9skB/zLrsM0zFCSCY1WTDdknJdK5gOe+QfoOquGeS7jH9REV0qF8ImblxT/n3b6AFnnBa/4MT/G7xHvAn/X2bYeldchwOXhwy+odTLX05NmtduznCCT/1Xi3d1ePBjRWWCnSBLtrfUGdqQp8Hui8C9h+urKu9BG4FdjXqumomz6paH3iB117FqCh544p/Y6uCEbE6J4gGcErmOoo+V/VPvVeOq/tMu+L6mtliR3YXjlR2agp0D2nzxlAES9EiFnL2HZQrv+IJVoGy6CdUqcDLnCNjI/B8qPf7s756aDajHt+qsvmnCpIxm9CXnxALM7HiJJHc6r0AWKQY5Fg+6/6RABWTWZPoKxxsFLjzG2PpsZaog1AB0bEzDm1cbRotRWbUkgJfLytvJL7cZKCbyEdqSXFAkN3Cg/g6C1wZe8edPf/czUV8GZzUImwd8AE0g239S42Y7sfVNNffSjie2RaNdEr7UWQRW9UMMIzLBV0In8/PbNgEzMulHnb1/RXUTeQ/e/+HT+o15eTuHxG36o6RqgPA3Pjs53AkvxHUhiW4r+B6blvW0/I2nZ5OaxH4dZI1KekNzn2luqbmTtaeaG3+PyaTwVp8VtixDhS94qO9g7AcuUiBQS8Ym38veXo2D8gmgPL4c0igjOojqfNRXTyBoDfXtTrBaB9zr9CPqbGrlEzOF6nG3WBeueFaV7drKBrx5TtLZo/AEhQZssannVxnsWIVEvX+Eh7kCdGG5cuC9SrAITIeYgEgoLJpMDpJsQ9TGIV/4Z/s6Ii2N58AkNLGQCjtLAhVD/RfoplM9790DJKua9fxVS/6S2ST+VYUrtrldzjJwhD6U/HZc5+bGUKFmJPNdeyIScsl7mW94GU34VRmgOD9U9NzmtWmwHm9zMhy5vzPLbgCemv/J8kuuLw6hN/jIBmq/ArdI75y8mfdMBKJaVmOpdYHYluruHuk+kDqG+sZQfPFetU5+x6m9Xu1ySPYVX6Q/wKeQcRuuG5hc/+fc///n2fsDIA==",
      "x-ss-req-ticket": "1763460000080",
      "x-ss-stub": "2A241D1637835DB4455DF0EDB5E93C47",
      "x-tt-dt": "",
      "x-tt-request-tag": "t=0;n=0",
      "x-vc-bdturing-sdk-version": "3.7.2.cn",
      "x-xs-from-web": "0"
    }
  },
  {
    "name": "post",
    "path": "/novel/player/video_detail/v1/",
    "pairs": [
      [
        "aid",
        "8662"
      ],
      [
        "query",
        "abc"
      ]
    ],
    "nowMillis": 1763460000111,
    "deviceId": "1234567890123456",
    "versionName": "7.4.3.32",
    "bodyHex": "{\"series_id\":\"1\"}",
    "entropy": {
      "EnvLaunch": 100,
      "EnvPID": 10001,
      "NowSecs": 1700000000,
      "MessageRandom": 268459213,
      "Random": 537185099,
      "PackedRandom": 851763957,
      "GorgonRandom": 4105,
      "HeliosRandom": 1073775175
    },
    "fixedEnv": {
      "PID": 12345,
      "PPID": 678,
      "LaunchMillis": 1763459000000,
      "Clock18": 766353820,
      "Clock19": 16,
      "Clock20": -1072050540,
      "Channel": "xiaomi_8662_64",
      "UnH": 2398682137,
      "Fkd": 1963693275,
      "Pd": 1442983616,
      "Sts": 27,
      "Lp": "2|520830913092|521433182354|2078052786776|1081701896",
      "Fl": "0|0|2523408538|2586339478|997724116|0|0|0|0|606600138",
      "Status": 369,
      "Device": null
    },
    "counter": null,
    "query": "aid=8662&query=abc&ts=1763460000&_rticket=1763460000111",
    "headers": {
      "Accept": "application/json; charset=utf-8,application/x-protobuf",
      "Content-Type": "application/json; charset=UTF-8",
      "passport-sdk-version": "50561",
      "sdk-version": "2",
      "x-argus": "oEMcaQ==",
      "x-gorgon": "8404091008009614adfdad9c55b737e263f1cc4bd3dcc1a5321e",
      "x-helios": "R4IAQP8P6mXgzqeZ83wAfa7wn+xpr1i/+HqS0MdHnntPxkJf",
      "x-khronos": "1763460000",
      "x-ladon": "aRxDoA==",
      "x-medusa": "pUMcaY0IU6PpNhEqn/ayRYIu0D9LywABJMr16sQyAfQCWBcWl5/NI+aNwWQwfurzq9RoypR6volF6LKbDgnUmC86qSmFJnSPKD4YsuC0zztcfkrEWgaQ2xzbjbFxKU0qNMKZ24PK8+p/hGWQy/oDQ+tHkxpUDhMfeaj/5L0Y8PyMdG81RqDCjRmI7AajlOXXAKaCyg/J+J6bUBiN8M9nB1oXMYF3wFSWr+SrO/58v0z+jqGTvVJXZSJDxGzP9LhL4/G4kDDuf3aVg9ZXx2m75fJFZAqRHzagc+XdSG5TJdV+kbkzK2yVp5m/Lt6lYiqvLM1WbDmh+iLxFvCeNJnloqZXBMlv4KC6qOhppoLu8FDrUR4FjbhmvZ6BlU8gJx6HBvP9g40rhd7j6CW60Oj6X+prEv+J5zMACd0QrWolSYffJzQIAh4QwVvULYh400Fq1XyFpLfuY8v5COoj70r5Uji2O/7B8MnVHjkofEXcmfvdYGc5GF8shOgsTFX6Q3OG8sVz+pL43f0xGZi13oX/AZbBwSq+bFch9fklgAUWR2uLP/WC0VK7FKnPcEo5e6b91mt1E9E283bNz1f6mPoyv9PF3tA9XIA9Up1xVhfnWDELm9Wzzv8rzIsc6+gSn+IBC2iCs8cJHnwRXXq1bHBisJggIOSJ/yawSnLWhN/16z5m2XSWUF6KqbNuqQoNnHkwe15hlKThNPuhuyTdrZZZBzWu/GcKeUhB1Cv7b26FfouD1xiz8VYvDl3m1FfKI7M06Q0SjsKWPMax5G078NEAtPoov199LNHUOb7/HT3i5c+w16qOjvLksz+/3T/+6q0l5nJ5g2QRRrRgd8+q3/XPucfLIfobj1CnPRhjJduls4EMl/HAar64o17r6PyYdpFUK/T3haYLUmSYhMVU0rwkAJk8X4iAcg+X+HJY1nkfsQ/w9RQ63qFdWK/B8tquP71RfwdFtrjh+NMmUJgX3XaP49uiFTZf1ePDPjacYVq0XQGip4vOqLuefQhAGQkN3DNIGitKQhS6jomCKEJ14KuKQGSyHgeahfuunYRKFfs/ux9Bh5ZeXNOe9CqU6agA32t22JclYkEyfKFcvRUYOkeGsMOVBmQmD+2CJdv//9/b///XBCA=",
      "x-ss-req-ticket": "1763460000111",
      "x-ss-stub": "D455887B54FFB6FDAC69A250AB24C03C",
      "x-tt-dt": "",
      "x-tt-request-tag": "t=0;n=0",
      "x-vc-bdturing-sdk-version": "3.7.2.cn",
      "x-xs-from-web": "0"
    }
  },
  {
    "name": "unicode",
    "path": "/reading/bookapi/search/tab/v",
    "pairs": [
      [
        "keyword",
        "中文 弹幕+测试"
      ],
      [
        "aid",
        "8662"
      ],
      [
        "device_type",
        "23127PN0CC"
      ],
      [
        "version_name",
        "7.4.3.32"
      ]
    ],
    "nowMillis": 1763460000148,
    "deviceId": "1234567890123456",
    "versionName": "7.4.3.32",
    "bodyHex": "",
    "entropy": {
      "EnvLaunch": 100,
      "EnvPID": 10001,
      "NowSecs": 1700000000,
      "MessageRandom": 268467132,
      "Random": 537289828,
      "PackedRandom": 867249820,
      "GorgonRandom": 4108,
      "HeliosRandom": 1073786292
    },
    "fixedEnv": {
      "PID": 12345,
      "PPID": 678,
      "LaunchMillis": 1763459000000,
      "Clock18": 766353820,
      "Clock19": 16,
      "Clock20": -1072050540,
      "Channel": "xiaomi_8662_64",
      "UnH": 2398682137,
      "Fkd": 1963693275,
      "Pd": 1442983616,
      "Sts": 27,
      "Lp": "2|520830913092|521433182354|2078052786776|1081701896",
      "Fl": "0|0|2523408538|2586339478|997724116|0|0|0|0|606600138",
      "Status": 369,
      "Device": null
    },
    "counter": 44,
    "query": "keyword=%E4%B8%AD%E6%96%87%20%E5%BC%B9%E5%B9%95%2B%E6%B5%8B%E8%AF%95&aid=8662&device_type=23127PN0CC&version_name=7.4.3.32&ts=1763460000&_rticket=1763460000157",
    "headers": {
      "Accept": "application/json; charset=utf-8,application/x-protobuf",
      "passport-sdk-version": "50561",
      "sdk-version": "2",
      "x-argus": "oEMcaQ==",
      "x-gorgon": "84040c1004055ab9bfdbbe369c4af1509ef0640f1f5012d2ec4c",
      "x-helios": "tK0AQAuCfAzPl9lgEi6FDhbCTlEVXSnE8tLU2hmLJH8WIoGd",
      "x-khronos": "1763460000",
      "x-ladon": "aRxDoA==",
      "x-medusa": "pUMcaY0IU6PpNhEqn/ayRYIu0D9kZAABc8qcLrEzgaoGGMNlO2Gum0d602T+phw4enDxQiVE1OT3EXdFyt1uE9aLuKNpVZsnOasVaBXqfkB41biGlkEWl6mnVnfegPnRVAl0LQOpYHH10aThqIlv9Xgo7XrJgd91a44eKsS1ui7gXE60v9/54dQrCuZAQzmbVBeRxo/GFclIt1zWF+wIIA5E6Pnyb6+bSR7OuncZSBbsr/EJ7SmDiHoDkhFmwmuWYC4i6hFVonwuJOg8h/sG09GBkhtVk+9MbRlzF67bt3EUV5rNqU8ZYiBfTu8Y8mVtghy/xQ01m1/m09wEzTB6SfTZCdeHGJdTiw8ZLyLnjwGiAKNjta5eSdy1rP1DtK/F7BiFuTYBL7O/qVr/PGR/Hgs+ypQquyhaZPJ2hNUElHLv6y+KKKFNsvrg5QhN52FkwEisMd6xsdXz3y0meVtfv7EbLFmIH2NaZuSiM+AoV/M1OoNuFHH/B8O1O6l0Ao+yZcy0Qz3Oy4kCzD+TR1CNXR9i/62H0yKi58PMBlDu3shc74BiGyAxSg9yrH+DyWRkp8Tmqh/Y6hrfWyUYKRPpm0qD9AiMCeseQu8mLXDEgZIQcTQv38kRIsdj1LNQOXAQInc3+gPIi51tyZEiCEvkYdbX5ZtwgDVbJBR1auBeW8tgZ8VNP1Glhaln5eoDkBi6tiktTYKMGgdBrwnzHUr98o9D1zFK7X1SZ8dA7q5HRrGGg8Yhu/RD7I/iBUllAUVC6OQRC0/ySNr/XVy59JWeU5KBLdqTV1kh34sa6STzDd1FuZrfaYINgNbX1vjDwEUYPz5BLjpFqHC+FomIzFLng5hJi6ZKse7moOBMTHQWhTzXZDDFddNv176bev+JgbQMGVJ0GvyTTyYbUHdgQALLYkNe0YfnIyEX05SbhbKCAEQsYQEcuFwbPorUv67nlWt36AFVlJnHMJAA5z9RCXMtWnMK0x3zr042WkQPEt/Nluf9G13KQwFqo+fkK3RxcoyzWg5x5K/286ndTf5c8BdW1SOf2j4GsmyBiH47+o5Zs40YWrPVpBO1Sno37ZTRcsrYUMzcf4jYP1b6K+AYVtn//8/Z//rLBiA=",
      "x-ss-req-ticket": "1763460000157",
      "x-tt-dt": "",
      "x-tt-request-tag": "t=0;n=0",
      "x-vc-bdturing-sdk-version": "3.7.2.cn",
      "x-xs-from-web": "0"
    }
  },
  {
    "name": "unicode",
    "path": "/reading/bookapi/search/tab/v",
    "pairs": [
      [
        "keyword",
        "中文 弹幕+测试"
      ],
      [
        "aid",
        "8662"
      ],
      [
        "device_type",
        "23127PN0CC"
      ],
      [
        "version_name",
        "7.4.3.32"
      ]
    ],
    "nowMillis": 1763460000370,
    "deviceId": "1234567890123456",
    "versionName": "7.4.3.32",
    "bodyHex": "",
    "entropy": {
      "EnvLaunch": 100,
      "EnvPID": 10001,
      "NowSecs": 1700000000,
      "MessageRandom": 268514646,
      "Random": 537918202,
      "PackedRandom": 960164998,
      "GorgonRandom": 4126,
      "HeliosRandom": 1073852994
    },
    "fixedEnv": {
      "PID": 12345,
      "PPID": 678,
      "LaunchMillis": 1763459000000,
      "Clock18": 766353820,
      "Clock19": 16,
      "Clock20": -1072050540,
      "Channel": "xiaomi_8662_64",
      "UnH": 2398682137,
      "Fkd": 1963693275,
      "Pd": 1442983616,
      "Sts": 27,
      "Lp": "2|520830913092|521433182354|2078052786776|1081701896",
      "Fl": "0|0|2523408538|2586339478|997724116|0|0|0|0|606600138",
      "Status": 369,
      "Device": null
    },
    "counter": 47,
    "query": "keyword=%E4%B8%AD%E6%96%87%20%E5%BC%B9%E5%B9%95%2B%E6%B5%8B%E8%AF%95&aid=8662&device_type=23127PN0CC&version_name=7.4.3.32&ts=1763460000&_rticket=1763460000398",
    "headers": {
      "Accept": "application/json; charset=utf-8,application/x-protobuf",
      "passport-sdk-version": "50561",
      "sdk-version": "2",
      "x-argus": "oEMcaQ==",
      "x-gorgon": "84041e10040528c199eb158907746ef38e53e6ee3b4bdbfc3df5",
      "x-helios": "QrIBQLi3BNl9MkPhQJfTqjgb4H50Jt6EDWVPVvCQczk0cvzh",
      "x-khronos": "1763460000",
      "x-ladon": "aRxDoA==",
      "x-medusa": "pUMcaY0IU6PpNhEqn/ayRYIu0D/6+gABdMqm9Co9AfAMGNPvQiq9i9yn3nwt1ODK4Ew4LWItPDlHxjoRf+SKEChHTQfTZqI05hK9eB3LuUD0oyIG3iIL2YDsgBPH7nvIUXR0fUPqyFBEzgJrlgBR8jLMGwKkyvj8g62/8Rl4mStoww6Kj2EhhpWn4FpLOyV68WCa4Ge9gzNd0Li0a7j3zkqRTDxP137eSb1YTRDRSRJ21iHByYbql0GPSoTUdMDj2GjOoJZrUIZIkmzMThWZ9DXgMMRwN/+duLfnmvIiTLZu+FHdgJRuH/PXz6zBYajgbcFjFOGpfjk4FSJe9abIa+P5lFk8QQo5bpqA0a60R4nl4WO11/uIuz8L4fZELaAdWxeRcU4gTUg3rntwUyJVgN+iw0wjar931Gz/vYcuY3XZPuzI7/enOqJsurUNHA7dnfFDetngiMuVJs1e1hOvC/RV1tSYcGgYZtHijflG9dJLvGaL6NelOooWmuBZ2ISvn9+xTaYEKpL6yQbemsk4EVdMHWgT4FILID/ZXchJ51h0BSbeVRxH3AzA6/RP3uQr4txq5WeUB8snGNa11Vkp6pisHKFrIOmnGfq+kvklz5jywoab1nUx57Hrn45cVjNQLTS5rL/Jppw2yrP71pzWZoOiUBSn3xngPZPPV2ULdd7zyowLtg2CmNkpGD3eOTvzURS4d1h+/W9vnIUFtrfVrx0jh+QKKGXmFCs5viNRIySU5YgWQgp2IP2O69RRP5Y7aQcYzEo/99O/PKQS8c25RVfzqAayw6jVUFE+PfYwe6AO4mqS8+kGtiZJuYYdBTsnfWYaYy1cBJUt2Z8a7p9Pah/cS/4OC+zzdh2A1u4sPUSM7U4qELAVqsdY3vaj85ygNPSlvWLglvaSlz2eM7EkMzDWp/vcy1Fl3e4vjeKhh1ZV5/OaboDvvtiWAgqdyHWjISu6CsBXpbf5es2kKi7AUdkqySI+Kcvh2/l4lbqCIRHnLWfCC3Nt8BgfvtS7USl0u/MElSezaTqCdw1SDSta9m4qt8+uzhcUsfKBPPDN1dN1BMsfJrC5EOTNH/qyIl9etCUQyy2sWED7cYjySND//4fQ//qDDyA=",
      "x-ss-req-ticket": "1763460000398",
      "x-tt-dt": "",
      "x-tt-request-tag": "t=0;n=0",
      "x-vc-bdturing-sdk-version": "3.7.2.cn",
      "x-xs-from-web": "0"
    }
  }
];

const toEnv = (e) => ({
  pid: e.PID, ppid: e.PPID, launchMillis: e.LaunchMillis,
  clock18: e.Clock18, clock19: e.Clock19, clock20: e.Clock20,
  channel: e.Channel, unH: e.UnH, sts: e.Sts, fkd: e.Fkd, pd: e.Pd,
  lp: e.Lp, fl: e.Fl, status: e.Status ?? 377, device: null,
});

const toEntropy = (e) => ({
  envLaunch: e.EnvLaunch, envPID: e.EnvPID, nowSecs: e.NowSecs,
  messageRandom: e.MessageRandom, random: e.Random, packedRandom: e.PackedRandom,
  gorgonRandom: e.GorgonRandom, heliosRandom: e.HeliosRandom,
});

test('SM3 / MD5 / getIV / sumMD5 / keyHash / xmxor 与 Go 一致', () => {
  assert.equal(I.bytesToHex(I.sm3Sum(I.stringToUtf8Bytes('abc'))),
    '66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0');
  assert.equal(I.bytesToHex(I.md5Raw(I.stringToUtf8Bytes('abc'))), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(I.bytesToHex(I.be32(I.sumMD5(I.stringToUtf8Bytes('0123456789ab')))), '281b35ce');
  assert.equal(I.bytesToHex(I.be32(I.getIV(0x20230928, I.stringToUtf8Bytes('hello world')))), '8d8dbc03');
  const key = I.hexToBytes('8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5');
  const { hash, seed } = I.keyHash(key, 2378451149);
  assert.equal(I.bytesToHex(hash), '1b35023431b99a949ab7b70fc50a30216076492a6229d102a7a33fa3a1104170');
  assert.equal(I.bytesToHex(seed), 'b0dff9ff');
  assert.equal(I.bytesToHex(I.xmxor(I.stringToUtf8Bytes('0123456789abcdefghij'), hash)),
    '5c69c37694106e8cbdb2e074619a1dda6c5a5a65');
});

test('f13_v5 头与尾匹配 SDK 向量（variant 5 / 12）', () => {
  assert.equal(F13_VECTORS.length, 80);
  for (const v of F13_VECTORS) {
    const raw = I.hexToBytes(v.raw);
    const sm3 = raw.subarray(0, 32);
    const body = raw.subarray(32, 48);
    const ts = (raw[48] | (raw[49] << 8) | (raw[50] << 16) | (raw[51] << 24)) >>> 0;
    const want = I.hexToBytes(v.want);
    assert.equal(I.bytesToHex(I.f13V5Tail(want.subarray(0, 16))), v.want.slice(32));
    const head = v.variant === 5 ? I.f13V5HeadMD5(sm3, body, ts) : I.f13V5HeadSHA(sm3, body, ts);
    assert.equal(I.bytesToHex(head), v.want.slice(0, 32), `f13 variant ${v.variant} ts ${ts}`);
  }
  assert.equal(I.f13V5Supported(5), true);
  assert.equal(I.f13V5Supported(12), true);
  assert.equal(I.f13V5Supported(0), false);
});

test('x-gorgon 与 x-helios 匹配 SDK 向量', () => {
  assert.equal(HEADER_VECTORS.length, 8);
  const flags = I.base64ToBytes('CA==');
  for (const v of HEADER_VECTORS) {
    const query = v.url.slice(v.url.indexOf('?') + 1);
    const body = v.body === '-' ? null : I.hexToBytes(v.body);
    const ts = Number(v.ts) >>> 0;
    const g = I.hexToBytes(v.gorgon);
    const gr = (g[2] | (g[3] << 8)) >>> 0;
    assert.equal(I.xGorgonFlags(query, body, body != null, ts, gr, flags), v.gorgon);
    const h = I.base64ToBytes(v.helios);
    const hr = (h[0] | (h[1] << 8) | (h[2] << 16) | (h[3] << 24)) >>> 0;
    assert.equal(I.heliosV5(ts, hr), v.helios);
  }
});

test('x-medusa 匹配 SDK 向量（emulator 布局）', () => {
  assert.equal(MEDUSA_VECTORS.length, 8);
  for (const v of MEDUSA_VECTORS) {
    const query = v.url.slice(v.url.indexOf('?') + 1);
    const body = v.body === '-' ? null : I.hexToBytes(v.body);
    const ts = Number(v.ts) >>> 0;
    const env = toEnv(JSON.parse(v.env));
    env.status = 377;
    const rawRnd = JSON.parse(v.rnd);
    const rnd = { message: rawRnd.Message, key: rawRnd.Key, packed: rawRnd.Packed };
    const input = I.newMedusaV5Input(query, body, ts);
    assert.ok(input);
    assert.equal(I.assembleMedusaV5(input, v.device, env, rnd), v.want);
  }
});

test('signHongguoPortableRequestWithEntropy 与 Go signRequest 逐字节一致（含 _rticket 分支循环）', () => {
  assert.equal(GOLDEN_CASES.length, 6);
  const offsets = new Set();
  for (const c of GOLDEN_CASES) {
    I.setProcessMedusaEnv(toEnv(c.fixedEnv));
    if (c.counter !== null) I.setMedusaCounter(c.counter);
    const body = c.bodyHex || null;
    const got = signHongguoPortableRequestWithEntropy(
      c.path, c.pairs, c.nowMillis, c.deviceId, c.versionName, body, toEntropy(c.entropy)
    );
    assert.equal(got.query, c.query, `query: ${c.name}`);
    assert.deepEqual(Object.keys(got.headers).sort(), Object.keys(c.headers).sort());
    for (const [k, v] of Object.entries(c.headers)) {
      assert.equal(got.headers[k], v, `header ${k}: ${c.name}`);
    }
    offsets.add(Number(got.headers['x-ss-req-ticket']) - c.nowMillis);
  }
  assert.ok(offsets.has(0), '应覆盖 offset=0');
  assert.ok([...offsets].some((o) => o > 0 && o < 256), '应覆盖 offset>0 的 _rticket 分支循环');
});

test('signHongguoPortableRequest 输出结构完整且支持字符串与 Uint8Array 请求体', () => {
  const pairs = [['aid', '8662'], ['device_type', '23127PN0CC'], ['device_brand', 'Xiaomi'], ['version_name', '7.4.3.32']];
  const now = 1763460000000;
  const body = '{"series_id":"1","text":"中文"}';
  const a = signHongguoPortableRequest('/novel/player/video_detail/v1/', pairs, now, '1234567890123456', '7.4.3.32', body);
  const b = signHongguoPortableRequest('/novel/player/video_detail/v1/', pairs, now, '1234567890123456', '7.4.3.32', I.stringToUtf8Bytes(body));
  assert.equal(a.query.includes('ts='), true);
  assert.equal(a.query.includes('_rticket='), true);
  for (const key of ['Accept', 'x-xs-from-web', 'x-ss-req-ticket', 'x-tt-request-tag', 'sdk-version',
    'passport-sdk-version', 'x-vc-bdturing-sdk-version', 'x-khronos', 'x-ladon', 'x-argus',
    'x-gorgon', 'x-helios', 'x-medusa', 'x-tt-dt', 'Content-Type', 'x-ss-stub']) {
    assert.equal(key in a.headers, true, `缺少 header ${key}`);
  }
  assert.equal(a.headers['x-ss-stub'], I.bytesToHex(I.md5Raw(I.stringToUtf8Bytes(body))).toUpperCase());
  assert.equal(a.headers['x-ladon'], I.bytesToBase64(I.be32(Number(a.headers['x-khronos']))));
  assert.equal(a.headers['x-argus'], I.bytesToBase64(I.le32(Number(a.headers['x-khronos']))));
  assert.match(a.headers['x-gorgon'], /^[0-9a-f]{52}$/);
  assert.equal(a.headers['x-gorgon'].slice(8, 12), '0405', 'device 布局使用 0405 flags');
  const offset = Number(a.headers['x-ss-req-ticket']) - now;
  assert.ok(offset >= 0 && offset < 256, 'branch-0 循环偏移应小于 256');
  for (const h of [a.headers, b.headers]) {
    const ts = Number(h['x-khronos']);
    const t = Uint8Array.from(I.concat(I.le32(5), I.hexToBytes('2d4b4fca49750d433fb5ae2c226dcc56')));
    for (let i = 0; i < t.length; i++) t[i] ^= (ts >>> ((i & 3) * 8)) & 255;
    assert.equal(I.bytesToHex(I.base64ToBytes(h['x-medusa']).subarray(0, 20)), I.bytesToHex(t));
  }
  const get = signHongguoPortableRequest('/reading/bookapi/search/tab/v', pairs, now, '1234567890123456', '7.4.3.32', null);
  assert.equal('x-ss-stub' in get.headers, false);
  assert.equal('Content-Type' in get.headers, false);
  assert.notEqual(get.headers['x-gorgon'], a.headers['x-gorgon']);
});

test('模块为纯 JS，无 Node 专有依赖', () => {
  const src = readFileSync(new URL('../../utils/hongguo-portable-sign.js', import.meta.url), 'utf8');
  assert.equal(/\brequire\s*\(/.test(src), false);
  assert.equal(/from\s+['"]node:/.test(src), false);
  assert.equal(/\bBuffer\b/.test(src), false);
});
