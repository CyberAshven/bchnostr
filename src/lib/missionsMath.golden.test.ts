import { describe, it, expect } from 'vitest';
import { fiatRewardToSats } from './missionsMath';

// Generated from the previous decimal.js implementation for parity verification.
const VECTORS = [
  { reward: "10.00", price: "250", ok: true, sats: "4000000", rewardFiat: "10", bchFiat: "250" },
  { reward: "250.00", price: "250.00", ok: true, sats: "100000000", rewardFiat: "250", bchFiat: "250" },
  { reward: "1", price: "3", ok: true, sats: "33333333", rewardFiat: "1", bchFiat: "3" },
  { reward: "2", price: "3", ok: true, sats: "66666667", rewardFiat: "2", bchFiat: "3" },
  { reward: "3", price: "200000000", ok: true, sats: "2", rewardFiat: "3", bchFiat: "200000000" },
  { reward: "1", price: "200000000", ok: true, sats: "1", rewardFiat: "1", bchFiat: "200000000" },
  { reward: "0.30", price: "0.10", ok: true, sats: "300000000", rewardFiat: "0.3", bchFiat: "0.1" },
  { reward: "0.1", price: "0.3", ok: true, sats: "33333333", rewardFiat: "0.1", bchFiat: "0.3" },
  { reward: "10.000", price: "250.0", ok: true, sats: "4000000", rewardFiat: "10", bchFiat: "250" },
  { reward: "0.00000001", price: "1000000000", ok: false, errorKind: "below" },
  { reward: "0", price: "250", ok: false, errorKind: "reward" },
  { reward: "10", price: "0", ok: false, errorKind: "price" },
  { reward: "abc", price: "250", ok: false, errorKind: "invalid-reward" },
  { reward: "10", price: "2.5.0", ok: false, errorKind: "invalid-price" },
  { reward: "-5", price: "250", ok: false, errorKind: "invalid-reward" },
  { reward: "0.0001", price: "123456.789", ok: false, errorKind: "below" },
  { reward: "999999.99", price: "1", ok: true, sats: "99999999000000", rewardFiat: "999999.99", bchFiat: "1" },
  { reward: "1000000", price: "999999.99999999", ok: true, sats: "100000000", rewardFiat: "1000000", bchFiat: "999999.99999999" },
  { reward: "751385.29630", price: "60374.5", ok: true, sats: "1244540818", rewardFiat: "751385.2963", bchFiat: "60374.5" },
  { reward: "722867.258549", price: "34043.25", ok: true, sats: "2123379109", rewardFiat: "722867.258549", bchFiat: "34043.25" },
  { reward: "978031.29496", price: "10468", ok: true, sats: "9343057843", rewardFiat: "978031.29496", bchFiat: "10468" },
  { reward: "812782.78943", price: "45055.25410165", ok: true, sats: "1803968939", rewardFiat: "812782.78943", bchFiat: "45055.25410165" },
  { reward: "192457.23", price: "29725", ok: true, sats: "647459142", rewardFiat: "192457.23", bchFiat: "29725" },
  { reward: "559695.0", price: "42400.9272", ok: true, sats: "1320006512", rewardFiat: "559695", bchFiat: "42400.9272" },
  { reward: "433998.12929690", price: "44048.7292927", ok: true, sats: "985268216", rewardFiat: "433998.1292969", bchFiat: "44048.7292927" },
  { reward: "793243.0369", price: "44817.69836", ok: true, sats: "1769932562", rewardFiat: "793243.0369", bchFiat: "44817.69836" },
  { reward: "985710.721676", price: "90550", ok: true, sats: "1088581692", rewardFiat: "985710.721676", bchFiat: "90550" },
  { reward: "652464.307", price: "52583.058587", ok: true, sats: "1240826085", rewardFiat: "652464.307", bchFiat: "52583.058587" },
  { reward: "549519.63096321", price: "90585.6", ok: true, sats: "606630227", rewardFiat: "549519.63096321", bchFiat: "90585.6" },
  { reward: "202002.305672", price: "94970", ok: true, sats: "212701175", rewardFiat: "202002.305672", bchFiat: "94970" },
  { reward: "342132.7838507", price: "67727.432565", ok: true, sats: "505161307", rewardFiat: "342132.7838507", bchFiat: "67727.432565" },
  { reward: "19927.698", price: "63442.9218583", ok: true, sats: "31410435", rewardFiat: "19927.698", bchFiat: "63442.9218583" },
  { reward: "372693.874701", price: "39357.05672107", ok: true, sats: "946955656", rewardFiat: "372693.874701", bchFiat: "39357.05672107" },
  { reward: "462839.618", price: "22386.501414", ok: true, sats: "2067494199", rewardFiat: "462839.618", bchFiat: "22386.501414" },
  { reward: "966298.1052", price: "55544.549094", ok: true, sats: "1739681249", rewardFiat: "966298.1052", bchFiat: "55544.549094" },
  { reward: "688032.14101", price: "99673", ok: true, sats: "690289387", rewardFiat: "688032.14101", bchFiat: "99673" },
  { reward: "31083.45470", price: "21488.54901634", ok: true, sats: "144651250", rewardFiat: "31083.4547", bchFiat: "21488.54901634" },
  { reward: "193858.363838", price: "80650.3", ok: true, sats: "240369055", rewardFiat: "193858.363838", bchFiat: "80650.3" },
  { reward: "819639", price: "51257.27", ok: true, sats: "1599068776", rewardFiat: "819639", bchFiat: "51257.27" },
  { reward: "229389.0329252", price: "22324.12381674", ok: true, sats: "1027538795", rewardFiat: "229389.0329252", bchFiat: "22324.12381674" },
  { reward: "791206.1", price: "82627.61836", ok: true, sats: "957556463", rewardFiat: "791206.1", bchFiat: "82627.61836" },
  { reward: "813096.1", price: "46125.032", ok: true, sats: "1762808750", rewardFiat: "813096.1", bchFiat: "46125.032" },
  { reward: "540528.707078", price: "57208.949", ok: true, sats: "944832437", rewardFiat: "540528.707078", bchFiat: "57208.949" },
  { reward: "711759.234", price: "16298.5456", ok: true, sats: "4367010723", rewardFiat: "711759.234", bchFiat: "16298.5456" },
  { reward: "358472.361", price: "33407.01470", ok: true, sats: "1073045180", rewardFiat: "358472.361", bchFiat: "33407.0147" },
  { reward: "828212.987", price: "9147.0985", ok: true, sats: "9054379233", rewardFiat: "828212.987", bchFiat: "9147.0985" },
  { reward: "242641.2501236", price: "11016.129", ok: true, sats: "2202599934", rewardFiat: "242641.2501236", bchFiat: "11016.129" },
  { reward: "942271.27496", price: "99188.94921", ok: true, sats: "949976063", rewardFiat: "942271.27496", bchFiat: "99188.94921" },
  { reward: "272445.03870909", price: "33719.25616", ok: true, sats: "807980572", rewardFiat: "272445.03870909", bchFiat: "33719.25616" },
  { reward: "310508.16109", price: "49621.0", ok: true, sats: "625759580", rewardFiat: "310508.16109", bchFiat: "49621" },
  { reward: "198878.54589034", price: "71488.7", ok: true, sats: "278195779", rewardFiat: "198878.54589034", bchFiat: "71488.7" },
  { reward: "541957.8301894", price: "24492.7238163", ok: true, sats: "2212729929", rewardFiat: "541957.8301894", bchFiat: "24492.7238163" },
  { reward: "964327.818727", price: "30831.4", ok: true, sats: "3127745800", rewardFiat: "964327.818727", bchFiat: "30831.4" },
  { reward: "882752.5", price: "94533", ok: true, sats: "933803540", rewardFiat: "882752.5", bchFiat: "94533" },
  { reward: "807735.09676987", price: "87137", ok: true, sats: "926971432", rewardFiat: "807735.09676987", bchFiat: "87137" },
  { reward: "782131.4", price: "36436.14", ok: true, sats: "2146581389", rewardFiat: "782131.4", bchFiat: "36436.14" },
  { reward: "942680.54", price: "37660.54909", ok: true, sats: "2503098236", rewardFiat: "942680.54", bchFiat: "37660.54909" },
  { reward: "766341.0", price: "30926.109438", ok: true, sats: "2477974158", rewardFiat: "766341", bchFiat: "30926.109438" },
  { reward: "94966.16505054", price: "63928.7250", ok: true, sats: "148550069", rewardFiat: "94966.16505054", bchFiat: "63928.725" },
  { reward: "654726.7", price: "25283.8", ok: true, sats: "2589510675", rewardFiat: "654726.7", bchFiat: "25283.8" },
  { reward: "502756.925638", price: "46988.96927", ok: true, sats: "1069946699", rewardFiat: "502756.925638", bchFiat: "46988.96927" },
  { reward: "697333", price: "23655.894", ok: true, sats: "2947819262", rewardFiat: "697333", bchFiat: "23655.894" },
  { reward: "815074.187", price: "10897.4121", ok: true, sats: "7479520638", rewardFiat: "815074.187", bchFiat: "10897.4121" },
  { reward: "300439.2", price: "616.50901", ok: true, sats: "48732329151", rewardFiat: "300439.2", bchFiat: "616.50901" },
  { reward: "272993.8323", price: "74055.0303454", ok: true, sats: "368636446", rewardFiat: "272993.8323", bchFiat: "74055.0303454" },
  { reward: "891974.92347838", price: "55848.3850545", ok: true, sats: "1597136466", rewardFiat: "891974.92347838", bchFiat: "55848.3850545" },
  { reward: "102259.47", price: "88839.2", ok: true, sats: "115106248", rewardFiat: "102259.47", bchFiat: "88839.2" },
  { reward: "839704.9454149", price: "995", ok: true, sats: "84392456826", rewardFiat: "839704.9454149", bchFiat: "995" },
] as const;

describe('missionsMath parity vectors', () => {
  for (const v of VECTORS) {
    it(`${v.reward} at ${v.price}`, () => {
      if (v.ok) {
        const result = fiatRewardToSats(v.reward, v.price);
        expect(result.sats.toString()).toBe(v.sats);
        expect(result.rewardFiat).toBe(v.rewardFiat);
        expect(result.bchFiat).toBe(v.bchFiat);
      } else {
        expect(() => fiatRewardToSats(v.reward, v.price)).toThrow();
        try {
          fiatRewardToSats(v.reward, v.price);
        } catch (error) {
          const message = error instanceof Error ? error.message : '';
          if (v.errorKind === 'below') expect(message).toMatch(/below one satoshi/i);
          if (v.errorKind === 'invalid-reward') expect(message).toMatch(/Invalid reward amount/i);
          if (v.errorKind === 'invalid-price') expect(message).toMatch(/Invalid BCH price: expected/i);
          if (v.errorKind === 'reward') expect(message).toMatch(/Invalid reward/i);
          if (v.errorKind === 'price') expect(message).toMatch(/Invalid BCH price/i);
        }
      }
    });
  }
});
