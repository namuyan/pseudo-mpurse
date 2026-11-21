// 自動生成: tools/gen-message-vectors.cjs（bitcore-lib 8.13.0 + bitcore-message 1.0.4）。手で編集しない。
// 参照実装 `util.bitcore.ts` の signMessage / verify の出力。V5（06 章 4）。

export interface MessageSpec { unit: string; count: number }
export interface SignVector {
  network: 'mainnet' | 'testnet';
  privateKey: string;
  address: string;
  message: string | MessageSpec;
  signature: string;
}
export interface VerifyVector {
  name: string;
  address: string;
  message: string;
  signature: string;
  /** 参照実装の応答。'throws' は参照実装が例外を投げた場合。 */
  expected: boolean | 'throws';
}

export const signVectors: SignVector[] = [
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: "hello",
    signature: "ICP+EDaqzQ1pHVmZhEtI/1XX4V8VoIt7S0ef+LJdmWvAUu9ef+bpnNhYHqkiy0yfgSEMTdGTqWg+t+0qzTiYkVs="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: "",
    signature: "IOu7w8E7T8wUW++z485+JhzUVxS0qx02ViuMjFEnEW/qF213fG3/5wQehPzdWMtYBb+fHqfQroXTceq+QDnMdP4="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: "こんにちは、モナコイン",
    signature: "IBpc7P3moRJ6MiUu59TZVKCI/ZipgGmpwqezD+Udx9lbOfYS+NQVxickty2RbLlhH2Zap02oNmelv87USW345Zw="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: "line1\nline2\r\nline3",
    signature: "HzN3Ut3tIvb+D/0jETSGVkd11dW15Eav0EXFCWzydPRTdZkDSXlDx1ChAcB03anbB49i4nPosfRDlODoSIs/1hA="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: "🐱 cat",
    signature: "IN5pylToStsKa5krcmDbYoWEmOptRN4UJBqbp5j5GvXvVeiNKNTv+fr4tYkEu/FtmjGTVntM0KGVeMOtCQG5xqw="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: "\ud800abc",
    signature: "IL4hC9SOQNlCpwDYmzVIUb8STp5USBKEE8r3nOfvPogNFEInJh/aZP8oXU4S4GP77u8Kde/ThTZb7TUgB8HibVs="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: "Monacoin Signed Message:\n",
    signature: "HxNFHRpYUTy3z86fKAs3AZXyEv2i3M4FkSjaHoszC59UA8CeGVCxpvlILf04+qmBr48gYrHUCloUS+WlvQxPRkU="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: {
      unit: "a",
      count: 252
    },
    signature: "H0gtUVRevVkd3lpQLt1/aVXhx8Sl5qmh52//MeHZjTV0PxRcvAokJUaYt7f2wYBBYN+DahTgESUqLQrlt1BK6tM="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: {
      unit: "a",
      count: 253
    },
    signature: "H/8rFgdsHJe4zn94EsyR1D2HzfbFbdd1fexeHa4myiUoU2ku+sJlmjNNJ4iaxLNNhngGIOHaleppkGFnJcZ0bzE="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: {
      unit: "あ",
      count: 300
    },
    signature: "H09OvRG1JePblldLLTqF7Z2psWj52Ue0N49s8cxxcp4wAvFh9dDcEeka4TW0hksb7w05Izi4VgFPOZJ8163ajWM="
  },
  {
    network: "mainnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "MJaRnao1s62a2zAKSkmG582KbLKianqb7v",
    message: {
      unit: "x",
      count: 70000
    },
    signature: "H6s7aJY4DsrUI+RlHgqaJwiDxx/IfFOVHSnVV6ZOmaOdERZh/ve1cWLA7YyyGaih8Q7J6tRNC5QMahHUUotzBIU="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: "hello",
    signature: "HzV8glUseFNgNhJYHv4tD873DuZw88MpAM+yCsdPOaEaRKWQVkhvEkiGaO5QQ/Ja1GTmMV9nZalKoHsvTBv+6T8="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: "",
    signature: "IMIutiZTLvvPLB5Ud11o9m0Jhr94qKCGxSmu8pTqpVPMBvMJUaKsC/0tt88w1RvmMvaK3+sy+sWkM1zmAZczXhk="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: "こんにちは、モナコイン",
    signature: "IN85iWLWnmPU7ZgZknTytBf7r8LIcKxSpBXngDQWkDnGRr5DrXhyIcYZ18FOeOYngLqeAZvJjKHB1C+Q/4yqU5s="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: "line1\nline2\r\nline3",
    signature: "Hy+SEEGjiUJ6vCryQnya/saEtQIORseanLKgE8wrTXk6fg6nNpGzc47P5ZmWrkg+Vr32RqP071nbtKRI90jykvw="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: "🐱 cat",
    signature: "H4yY3ydi0IdJRlwsV+Mcy1TvcSeHdA7AhnC7b/4MK0ZkcQ6uHw+VqghWnLqjb4sKPu5QttNc65hmYR6Agcs3FPw="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: "\ud800abc",
    signature: "ILxbno0xFpfTo8HalusQpDj1bYC2kUC3ggrHAIE1TiaZNVN5OuIs9br/pnG3Z2aKKrK1siVQxRaOh3Z9FsrXSho="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: "Monacoin Signed Message:\n",
    signature: "H8ppBlsz1qUsOf7dmBR/OIuIVQdpnLTTJxDXjxSaeNArJC3HCNT061frX2zRjHjoLX/xkx6bUL6BUVoJOivrL5c="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: {
      unit: "a",
      count: 252
    },
    signature: "ID78jKiqpiGvU3kgv8x3iLPSi2dSx3FocZ2w5RbjjmPjdoe7w8GUArKokCbbi2Dn6SWPPyBNNN0UsozSTiKwcVo="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: {
      unit: "a",
      count: 253
    },
    signature: "IKL2HcJVQgJeTs/k4H/1I+a6CqP3WIGKXX/SvXHQ1Tj6VDa5amqDhZxNWhq5QmWSJj/T/Nbx96h7RTbyRUNIxBc="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: {
      unit: "あ",
      count: 300
    },
    signature: "IDN3RQPWHq2viag/Kr2y2KHuPKv7uxg+U8ti8pTInvxrJfOT3OIlX/qTT4Kln4v0zPzMQhebWkhJgZsbn9DOVv8="
  },
  {
    network: "mainnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "MCfUZ1w4JtBWQF5DwrHLCCpXUnxTYhEh89",
    message: {
      unit: "x",
      count: 70000
    },
    signature: "ILtM9tvIrbuMfCO5XMjj5RtNCSIU2ySTKcoQlVin62pWJztN45DQ1m3JC60Yc+fJSyIQyerRjhHXjmDpwgm1/zg="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "",
    signature: "IJVjXZlq4xKUKqOA5Vzta6wGYXLsGjVbrCHKzF1tjf+5JsiIS4gBieStVDJeJszkL9eVTSGAtTvm6G4NIQaRvlw="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "こんにちは、モナコイン",
    signature: "H7V7gBh/cHaiwv53TMgoGUeO2SVjE+FkN/zA8SrAObPTGE4lbKsY3nsVwyd4igzGn7/yGW+5G+tAoGUbnWc8wck="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "line1\nline2\r\nline3",
    signature: "H8FTV/QtLataFVQZUvNTpJA0J5RTBWeCetvT3JsK2qWLDxGhK9x1yDeSQJz7r87NbpfPt0oFfObwAbFSH+mD/q4="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "🐱 cat",
    signature: "IFVqC5P/634sY/gWwUbogm4Wh0U44tmDiG6OIC7xoKQhR7hHDY/NVbeXFYy34K5WlKDUPFnCvDknZFodu0PpqsA="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "\ud800abc",
    signature: "IJsnhkwIL4cZXtgLoZFEuVE6qxNszd3YJB2PLTJYA3x0deKJaiPEKN43sG7N6f0DwAIclFqUzPCfpBZyYlmaLe4="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "Monacoin Signed Message:\n",
    signature: "HyHnS8TY7o7S+I53aoX7sZlC4E9GAOxW2EdoH/2QttnbXL2pzIU+WCNvCQb1JvzRzZgbVtol+qCmMCGjJHtGq/M="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: {
      unit: "a",
      count: 252
    },
    signature: "IAf3v528yXgY4QThCxPfm66nDCJ186IRjK5Q+VxB/BSrHoaH7IobojFz8QeOf7O+GkoFCBPZbqwkshohYfTxxcQ="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: {
      unit: "a",
      count: 253
    },
    signature: "IERfFQYXqLygAxIJphaOK1mQFCdIs20G2c2iZ8KCfjRMWYU/x5WR6IMOffuPpp7AFc4/w2VBYzhJ/UiyxChmCr4="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: {
      unit: "あ",
      count: 300
    },
    signature: "IKamlKM2EsRuSGaEugRdrtcqQe15s1OBjZSuEmLj+7w5UgXXOkCVsPtXK4uVavz4nU7EMfSdDAznNC2mK/yNSO4="
  },
  {
    network: "mainnet",
    privateKey: "562ad609248248752d06abeb2a17158f7c7f647006b33d948829aad0b37f8671",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: {
      unit: "x",
      count: 70000
    },
    signature: "HxWCZ6+1JckyUsavWoFr/9pOyaL02Pydwj0RyIs6czUqMn/7L9FBnXiizqIWeuk2fXpOtTApd4H/5/Sf/OhiQgk="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "hello",
    signature: "IHhBD0LrzCrtYT8QNNSy995z1cSZZbKWkzuIETLErBs7MS7hF0dd0rCK8QofQW4VULkoZcnmuaJ17HcwAdpnL2s="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "",
    signature: "H529d0vB22JUg+hUd+qBNo3HDRQpAyQXZq7CUld/79qqZZqkSNlpip0YrjokktQc8ozIJU3gwtWFu1ja/lF29tw="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "こんにちは、モナコイン",
    signature: "H6PWaBse/Lgbot77M3495+//ie22gb2+m1HhWv/P8JHEaM/KxanlTekW9upVqI5ahsQMqw7EQTuSgCfyaeHo2cg="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "line1\nline2\r\nline3",
    signature: "H7zZ5q+aH67MNoqWHom/Rxw9xWJue/RH5ZesEuMZaJcgFXtxdb6nAhdzOMh0t3nxqEcNNKeyq/hljzM9tOn4Ois="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "🐱 cat",
    signature: "IJ2w+hkcGgsPrTCPA/b8p3jibKtZ32AKsS4vf+pfXxi3cr+FXr3WuqpuHR/n/et98rZnXtwCeGfusojQwmromaw="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "\ud800abc",
    signature: "IEJUHqaP0MeDHANbhYHL5pvcItl4iMgtMh6uD0hfUvqCForbpITMm5XmgFWwrpf4Thp71FLZKBgGyiSTSSY2XxM="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "Monacoin Signed Message:\n",
    signature: "IGoplqSsfyTGR4UVbAJmd+RwRTYxwxtIJKUgo9Ks4eNLIK5bh4e1MjcdwXDvHtmygcSWPa7Thda47z98Dck5NVQ="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: {
      unit: "a",
      count: 252
    },
    signature: "H0Ken5P1vwHfEI3iWemrocB+/eq/ydNQT0eV7du+JlyvRMTuzL0/Wh6FGmzKfwpvys2bSMJM+eBUfRkigD8eyKw="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: {
      unit: "a",
      count: 253
    },
    signature: "IOYGTn9QyB1m0L5t0YNpMexQu7dxGLO5JgiCd+Tkq7WeW8WYka/GeKBucDe5F8K9d2aZAEpCVlLtk1dtakAV7xM="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: {
      unit: "あ",
      count: 300
    },
    signature: "H4bWIkBEtg5EP3KdiYiFLWKNc//Rrkus0CU8117gUI7TW7Y1Kjw+zUktaaR5Vc95n4SVLuxvpCgdievUS6+l4v8="
  },
  {
    network: "mainnet",
    privateKey: "4cffeddb2a8abfe7992d4c9a2efb5dd5a898fcfb8d6f12942ca4c142a497680c",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: {
      unit: "x",
      count: 70000
    },
    signature: "ICw93ZlAw2IFRfi8aKnTcfvIptqydtIMRVgq7P3rbi4KMIzGGV9QdXZ8gV03E1La3oXU24hpAa0sur4yF6JAdEU="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: "hello",
    signature: "IHxLrH93jUcAK8dEairfz0SyOrAWrqHZF5uaOIZ4P8piU8Z9Fq4Qey8S9fbvLgkgyc4Kh9YMwEYKoYIq7mRLV4g="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: "",
    signature: "HwxIRvScNBCN7hv5UoxQijvRAudMqqIMumLTBc50uO8eC8MV0R780/jA4AUn0rIqNByaXtKXknlGWL2JIZXHbs4="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: "こんにちは、モナコイン",
    signature: "IPsaYUIdsBhPpv5cm8H1kxHwaeAtCrsckhY5Pu/fe+k/e/J2vbxq1S7zWdGN7d2MX4l4YTpMfyyn2SA6im1sDLk="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: "line1\nline2\r\nline3",
    signature: "H5AoxtX4R4wLMe27XiWgm3RWOwFmwB4o5cFVKexXGnCdbejWoQAipBTvwBD+llR8i76BVt7aRMXYSB1BAoPXat8="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: "🐱 cat",
    signature: "IG/gtNDOIBkEeU2IJD8uYM/lYj/1m8Ti+P4fot2/JeKFLXp4PeAh6rewBzptSjSV5trWGbcu9G7Pe+Z0EsoUe24="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: "\ud800abc",
    signature: "IAbAh/y3DDv3AtNqx9BXO7d+Iq3ZRVGKLt3opv/oWkI/BhSNI5CuwINpLcpGm7U1WwKEfIV5wWjoqKn5lXEhX1M="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: "Monacoin Signed Message:\n",
    signature: "ILBsXCZ7WwGSmULxFi9XvSKSKoXRDHeJ/hjMHGbSbKj4Lwn9mUTS7WsvjtGIRJ4UXlSNK3hZGAjMFKaNU8hGGiY="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: {
      unit: "a",
      count: 252
    },
    signature: "IL85ah3ko8DL0tZN2OsfbxzaO8mVk459lcRHjuTVRG9LR5p/vlSAXFSiuvP9YMfruDmY7LcNUSUFXB+Ui7xWrjE="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: {
      unit: "a",
      count: 253
    },
    signature: "IGLEcBNkbLMABVyGDUcsPemnvLW0FFS9sCpnn9BkHLEKTcLmKeyWWOpiQoJLTap7osbu38yBDvmwTDz9kz8GQ4Q="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: {
      unit: "あ",
      count: 300
    },
    signature: "H816uchCjKpMjPIpK1Zozxdq+GqiMC3nmu7JR8oBUIZ7HxEeuoPmSA8NsD1EWmkcvAKovgRQPlgthD3D7jD0XqU="
  },
  {
    network: "mainnet",
    privateKey: "9a27bf4f7fbcef8b9f29038bb6fe95a364fb32c957d6ea4a8687ffc13ab80ccb",
    address: "MKqRk6NNBtSmrSNGFeHzJ9EK1X4ses5pzi",
    message: {
      unit: "x",
      count: 70000
    },
    signature: "IBwEwZJxoTDZehKYI+h4t/E886XMZPM0COGy+zYLvCh4YK6sXi6+ohcu8ryzk3oH0YJ6HURIEwscRfaIQc+0hyM="
  },
  {
    network: "testnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "mrCDrCybB6J1vRfbwM5hemdJz73FwDBC8r",
    message: "hello",
    signature: "IOqg97C+MWR0zfIb+4RJ2eQm5Tchu7MgIOUA5cLNcjpZW5ahZbEOkkAVINHFTDqOHwsXDTjKnqc9uw6sGvEdeX4="
  },
  {
    network: "testnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "mrCDrCybB6J1vRfbwM5hemdJz73FwDBC8r",
    message: "",
    signature: "IAgSB0jRtRS27cfIT2/GzlGqmaEeIplnzO3AncQDhWTUG/p1Q6z4dk8dmaFY0fOJd7OrtfpIThaPY16EaPd+RQ4="
  },
  {
    network: "testnet",
    privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
    address: "mrCDrCybB6J1vRfbwM5hemdJz73FwDBC8r",
    message: "こんにちは、モナコイン",
    signature: "IEq86KFH0hyUH8y+NmEj3ANk2AjTOf2nNDE0ulKHT3tKA/L65jkmbwvc7UDB5Ug8L2SqiRgPLdX4IlKsMpoOBU8="
  },
  {
    network: "testnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "mkHGce7dctSxHgaWSSbmmrRWsZfzz7MxMk",
    message: "hello",
    signature: "HxXbCL3K5+yXZrsVnrRXCIwLvMHMddZDZQ4RyTHy1lajPbCMzDLSLB/wJzD0EklLibibXecglvkAR5ts3MsEhAo="
  },
  {
    network: "testnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "mkHGce7dctSxHgaWSSbmmrRWsZfzz7MxMk",
    message: "",
    signature: "H1pawO/njOBEt657vA0y6eLkudkKNIJDmC/SsZ0FghG3GFtcxgA4PdtN2/naKUUq1rOLlA4vKR066KI9CDGYGJQ="
  },
  {
    network: "testnet",
    privateKey: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
    address: "mkHGce7dctSxHgaWSSbmmrRWsZfzz7MxMk",
    message: "こんにちは、モナコイン",
    signature: "IE4aic665hhRZXlf4LsMJItVfgBJZswvp9BvYlGJkFZuMTArETjPdDnh8CueOxjq8CI3m0a+Iaj084a83SLeiWI="
  }
];

export const verifyVectors: VerifyVector[] = [
  {
    name: "正しい署名",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: true
  },
  {
    name: "メッセージが違う",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hellp",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: false
  },
  {
    name: "アドレスが違う（別の鍵）",
    address: "MTi1R9sFb66prXyTSnZkK3NQS8oMvL2Ekq",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: false
  },
  {
    name: "r を 1 ビット変える",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "IPqPPGxRV6IH2gP1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: false
  },
  {
    name: "s を 1 ビット変える",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLOJyO5PI1My02TeYXovV0=",
    expected: false
  },
  {
    name: "回復 ID を変える",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "H/qPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: false
  },
  {
    name: "圧縮フラグを落とす（header - 4）",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "HPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: false
  },
  {
    name: "high-S（s を N - s にして、回復 ID の偶奇を反転）",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "H/qPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNdiXLubNOVRPNVa7hdSZUmRPfftcL2DBLu9ITLE0pNg+Q=",
    expected: true
  },
  {
    name: "header が範囲外（26）",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "GvqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: "throws"
  },
  {
    name: "header が範囲外（35）",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "I/qPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: "throws"
  },
  {
    name: "長さが 64 バイト",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovQ==",
    expected: "throws"
  },
  {
    name: "長さが 66 バイト",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0A",
    expected: true
  },
  {
    name: "base64 でない文字列",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Ne",
    message: "hello",
    signature: "!!!",
    expected: "throws"
  },
  {
    name: "アドレスの文字が不正",
    address: "MF5WAVyT9BviaFkms3DzVzyGrHTNofA8Na",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: "throws"
  },
  {
    name: "testnet のアドレスで検証",
    address: "mnhJE8A2TCCAThG4MdYS5eaGF4AvEW3v5V",
    message: "hello",
    signature: "IPqPPGxRV6IH2gL1lgtcEPBBy8C4NfRvQXkjP8vzWlNddo0RkyxquwyqlEeitmrZucLPJyO5PI1My02TeYXovV0=",
    expected: true
  }
];
