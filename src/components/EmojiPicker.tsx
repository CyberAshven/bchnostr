import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Search, Clock, X } from 'lucide-react';

// ── Emoji data ────────────────────────────────────────────────────
// Organised by category — emojis stored as plain strings
const CATEGORIES: { id: string; label: string; emoji: string; emojis: string[] }[] = [
  {
    id: 'recent',
    label: 'Recently Used',
    emoji: '\uD83D\uDD50',
    emojis: [], // populated from localStorage at runtime
  },
  {
    id: 'popular',
    label: 'Popular & BCH',
    emoji: '\uD83D\uDFE2',
    emojis: [
      // BCH & crypto vibes
      '\uD83D\uDFE2','\uD83D\uDCB0','\uD83D\uDCB5','\uD83D\uDCB8','\uD83E\uDE99','📈','\uD83D\uDCC9','🚀','\uD83C\uDF19','\uD83D\uDC8E','\u26CF\uFE0F','\uD83D\uDD17','\uD83C\uDFE6','\uD83D\uDCB3','\uD83E\uDD11','\uD83D\uDCB9','\uD83E\uDDFE','\uD83C\uDFE7',
      // Most-used reactions
      '\uD83D\uDC4D','\uD83D\uDC4E','❤\uFE0F','🔥','\uD83D\uDE02','\uD83D\uDE2D','\uD83E\uDD23','\uD83D\uDE0D','\uD83E\uDD7A','\uD83D\uDE31','\uD83E\uDD2F','\uD83D\uDCAF','✅','\u274C','\u26A1','🎉','\uD83D\uDE4F','\uD83D\uDC40',
      '\uD83D\uDCAA','\uD83E\uDEE1','\uD83E\uDEF6','\uD83E\uDD1D','✨','\uD83D\uDCAB','⭐','\uD83C\uDF1F','🏆','🎯','\uD83C\uDF8A','\uD83E\uDD73','\uD83D\uDE0E','\uD83E\uDD19','\uD83E\uDD18','\uD83E\uDEF0',
      // Common text reactions
      '\uD83D\uDC4F','\uD83D\uDE4C','\uD83D\uDE0F','\uD83E\uDD14','\uD83D\uDE24','\uD83E\uDD72','\uD83E\uDEE0','\uD83D\uDE2E\u200D\uD83D\uDCA8','\uD83E\uDD37','\uD83E\uDD26','\uD83D\uDC80','\u2620\uFE0F','\uD83D\uDDFF','\uD83E\uDEE3','\uD83E\uDEE2','\uD83D\uDE36\u200D\uD83C\uDF2B\uFE0F',
    ],
  },
  {
    id: 'smileys',
    label: 'Smileys & People',
    emoji: '\uD83D\uDE00',
    emojis: [
      '\uD83D\uDE00','\uD83D\uDE03','\uD83D\uDE04','\uD83D\uDE01','\uD83D\uDE06','\uD83D\uDE05','\uD83E\uDD23','\uD83D\uDE02','\uD83D\uDE42','\uD83D\uDE43','\uD83D\uDE09','\uD83D\uDE0A','\uD83D\uDE07','\uD83E\uDD70','\uD83D\uDE0D','\uD83E\uDD29','\uD83D\uDE18','\uD83D\uDE17','\uD83D\uDE1A','\uD83D\uDE19',
      '\uD83E\uDD72','\uD83D\uDE0B','\uD83D\uDE1B','\uD83D\uDE1C','\uD83E\uDD2A','\uD83D\uDE1D','\uD83E\uDD11','\uD83E\uDD17','\uD83E\uDD2D','\uD83E\uDD2B','\uD83E\uDD14','\uD83E\uDD10','\uD83E\uDD28','\uD83D\uDE10','\uD83D\uDE11','\uD83D\uDE36','\uD83D\uDE36\u200D\uD83C\uDF2B\uFE0F','\uD83D\uDE0F','\uD83D\uDE12','\uD83D\uDE44',
      '\uD83D\uDE2C','\uD83E\uDD25','\uD83D\uDE0C','\uD83D\uDE14','\uD83D\uDE2A','\uD83E\uDD24','\uD83D\uDE34','\uD83D\uDE37','\uD83E\uDD12','\uD83E\uDD15','\uD83E\uDD22','\uD83E\uDD2E','\uD83E\uDD27','\uD83E\uDD75','\uD83E\uDD76','\uD83E\uDD74','\uD83D\uDE35','\uD83D\uDE35\u200D\uD83D\uDCAB','\uD83E\uDD2F','\uD83E\uDD20',
      '\uD83E\uDD73','\uD83E\uDD78','\uD83D\uDE0E','\uD83E\uDD13','\uD83E\uDDD0','\uD83D\uDE15','\uD83E\uDEE4','\uD83D\uDE1F','\uD83D\uDE41','\u2639\uFE0F','\uD83D\uDE2E','\uD83D\uDE2F','\uD83D\uDE32','\uD83D\uDE33','\uD83E\uDD7A','\uD83E\uDD79','\uD83D\uDE26','\uD83D\uDE27','\uD83D\uDE28','\uD83D\uDE30',
      '\uD83D\uDE25','\uD83D\uDE22','\uD83D\uDE2D','\uD83D\uDE31','\uD83D\uDE16','\uD83D\uDE23','\uD83D\uDE1E','\uD83D\uDE13','\uD83D\uDE29','\uD83D\uDE2B','\uD83E\uDD71','\uD83D\uDE24','\uD83D\uDE21','\uD83D\uDE20','\uD83E\uDD2C','\uD83D\uDE08','\uD83D\uDC7F','\uD83D\uDC80','\u2620\uFE0F','\uD83D\uDCA9',
      '\uD83E\uDD21','\uD83D\uDC79','\uD83D\uDC7A','\uD83D\uDC7B','\uD83D\uDC7D','\uD83D\uDC7E','🤖','\uD83D\uDE3A','\uD83D\uDE38','\uD83D\uDE39','\uD83D\uDE3B','\uD83D\uDE3C','\uD83D\uDE3D','\uD83D\uDE40','\uD83D\uDE3F','\uD83D\uDE3E',
      '\uD83E\uDEE0','\uD83E\uDEE1','\uD83E\uDEE2','\uD83E\uDEE3','\uD83E\uDEE5','\uD83D\uDE2E\u200D\uD83D\uDCA8','\uD83E\uDEF6',
      // Hands & gestures
      '\uD83D\uDC4B','\uD83E\uDD1A','\uD83D\uDD90\uFE0F','\u270B','\uD83D\uDD96','\uD83E\uDEF1','\uD83E\uDEF2','\uD83E\uDEF3','\uD83E\uDEF4','\uD83D\uDC4C','\uD83E\uDD0C','\uD83E\uDD0F','\u270C\uFE0F','\uD83E\uDD1E','\uD83E\uDEF0','\uD83E\uDD1F','\uD83E\uDD18','\uD83E\uDD19',
      '\uD83D\uDC48','\uD83D\uDC49','\uD83D\uDC46','\uD83D\uDD95','\uD83D\uDC47','\u261D\uFE0F','\uD83E\uDEF5','\uD83D\uDC4D','\uD83D\uDC4E','\u270A','\uD83D\uDC4A','\uD83E\uDD1B','\uD83E\uDD1C','\uD83D\uDC4F','\uD83D\uDE4C','\uD83E\uDEF6','\uD83D\uDC50','\uD83E\uDD32','\uD83E\uDD1D','\uD83D\uDE4F',
      '\u270D\uFE0F','\uD83D\uDC85','\uD83E\uDD33','\uD83D\uDCAA','\uD83E\uDDBE','\uD83E\uDDBF','\uD83E\uDDB5','\uD83E\uDDB6',
      '\uD83D\uDC42','\uD83E\uDDBB','\uD83D\uDC43','\uD83E\uDEC0','\uD83E\uDEC1','\uD83E\uDDE0','\uD83E\uDDB7','\uD83E\uDDB4','\uD83D\uDC40','\uD83D\uDC41\uFE0F','\uD83D\uDC45','\uD83D\uDC44','\uD83D\uDC8B','\uD83E\uDEE6',
      // People
      '\uD83D\uDC76','\uD83E\uDDD2','\uD83D\uDC66','\uD83D\uDC67','\uD83E\uDDD1','\uD83D\uDC71','\uD83D\uDC68','\uD83E\uDDD4','\uD83E\uDDD4\u200D\u2642\uFE0F','\uD83E\uDDD4\u200D\u2640\uFE0F','\uD83D\uDC69','\uD83E\uDDD3','\uD83D\uDC74','\uD83D\uDC75',
      '\uD83D\uDE4D','\uD83D\uDE4E','\uD83D\uDE45','\uD83D\uDE46','\uD83D\uDC81','\uD83D\uDE4B','\uD83E\uDDCF','\uD83D\uDE47','\uD83E\uDD26','\uD83E\uDD37','\uD83E\uDDD1\u200D\u2695\uFE0F','\uD83E\uDDD1\u200D\uD83C\uDF93','\uD83E\uDDD1\u200D\uD83C\uDFEB','\uD83E\uDDD1\u200D\u2696\uFE0F','\uD83E\uDDD1\u200D\uD83C\uDF3E','\uD83E\uDDD1\u200D\uD83C\uDF73','\uD83E\uDDD1\u200D\uD83D\uDD27','\uD83E\uDDD1\u200D\uD83C\uDFED',
      '\uD83E\uDDD1\u200D\uD83D\uDCBC','\uD83E\uDDD1\u200D\uD83D\uDD2C','\uD83E\uDDD1\u200D\uD83D\uDCBB','\uD83E\uDDD1\u200D\uD83C\uDFA4','\uD83E\uDDD1\u200D\uD83C\uDFA8','\uD83E\uDDD1\u200D\u2708\uFE0F','\uD83E\uDDD1\u200D🚀','\uD83E\uDDD1\u200D\uD83D\uDE92','\uD83E\uDDD1\u200D\uD83E\uDDAF','\uD83E\uDDD1\u200D\uD83E\uDDBC','\uD83E\uDDD1\u200D\uD83E\uDDBD',
      '\uD83E\uDD36','\uD83C\uDF85','\uD83E\uDDD9','\uD83E\uDDDA','\uD83E\uDDDB','\uD83E\uDDDC','\uD83E\uDDDD','\uD83E\uDDDE','\uD83E\uDDDF','\uD83E\uDDB8','\uD83E\uDDB9','\uD83E\uDDCC','\uD83E\uDDD1\u200D\uD83C\uDF84',
      '\uD83D\uDC8F','\uD83D\uDC91','\uD83D\uDC6A','\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC66','\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67','\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC66','\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC66\u200D\uD83D\uDC66','\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC67',
      '\uD83D\uDDE3\uFE0F','👤','👥','\uD83E\uDEC2','\uD83D\uDC63','\uD83E\uDDF3','\uD83C\uDF02','\u2602\uFE0F','\uD83C\uDF92','👑','\uD83D\uDC52','\uD83C\uDFA9','\uD83E\uDDE2','\uD83E\uDE96','\u26D1\uFE0F','\uD83C\uDF93',
      '\uD83D\uDC8D','\uD83D\uDC54','\uD83D\uDC55','\uD83D\uDC56','\uD83E\uDDE3','\uD83E\uDDE4','\uD83E\uDDE5','\uD83E\uDDE6','\uD83D\uDC57','\uD83D\uDC58','\uD83E\uDD7B','\uD83E\uDE71','\uD83E\uDE72','\uD83E\uDE73','\uD83D\uDC59','\uD83D\uDC5A','\uD83D\uDC5B','\uD83D\uDC5C','\uD83D\uDC5D','\uD83C\uDF80','\uD83E\uDEAD','\uD83E\uDEAE',
      '\uD83D\uDC5E','\uD83D\uDC5F','\uD83E\uDD7E','\uD83E\uDD7F','\uD83D\uDC60','\uD83D\uDC61','\uD83E\uDE70','\uD83D\uDC62','\uD83E\uDE74','\uD83D\uDC53','\uD83D\uDD76\uFE0F','\uD83E\uDD7D',
    ],
  },
  {
    id: 'nature',
    label: 'Animals & Nature',
    emoji: '\uD83D\uDC36',
    emojis: [
      '\uD83D\uDC36','\uD83D\uDC31','\uD83D\uDC2D','\uD83D\uDC39','\uD83D\uDC30','\uD83E\uDD8A','\uD83D\uDC3B','\uD83D\uDC3C','\uD83D\uDC3B\u200D\u2744\uFE0F','\uD83D\uDC28','\uD83D\uDC2F','\uD83E\uDD81','\uD83D\uDC2E','\uD83D\uDC37','\uD83D\uDC3D','\uD83D\uDC38','\uD83D\uDC35','\uD83D\uDE48','\uD83D\uDE49','\uD83D\uDE4A',
      '\uD83D\uDC12','\uD83D\uDC14','\uD83D\uDC27','\uD83D\uDC26','\uD83D\uDC26\u200D\u2B1B','\uD83D\uDC24','\uD83D\uDC23','\uD83D\uDC25','\uD83E\uDD86','\uD83E\uDD85','\uD83E\uDD89','\uD83E\uDD87','\uD83D\uDC3A','\uD83D\uDC17','\uD83D\uDC34','\uD83E\uDD84','\uD83D\uDC1D','\uD83E\uDEB2','\uD83D\uDC1B','\uD83E\uDD8B',
      '\uD83D\uDC0C','\uD83D\uDC1E','\uD83D\uDC1C','\uD83E\uDEB3','\uD83E\uDEB0','\uD83E\uDD9F','\uD83E\uDD97','\uD83D\uDD77\uFE0F','\uD83D\uDD78\uFE0F','\uD83E\uDD82','\uD83D\uDC22','\uD83D\uDC0D','\uD83E\uDD8E','\uD83E\uDD96','\uD83E\uDD95','\uD83D\uDC19','\uD83E\uDD91','\uD83E\uDD90','\uD83E\uDD9E','\uD83E\uDD80',
      '\uD83E\uDEBC','\uD83D\uDC21','\uD83D\uDC20','\uD83D\uDC1F','\uD83D\uDC2C','\uD83D\uDC33','\uD83D\uDC0B','\uD83E\uDD88','\uD83E\uDEB8','\uD83D\uDC0A','\uD83D\uDC05','\uD83D\uDC06','\uD83E\uDD93','\uD83E\uDECF','\uD83E\uDD8D','\uD83E\uDDA7','\uD83E\uDDA3','\uD83D\uDC18','\uD83E\uDD9B','\uD83E\uDD8F',
      '\uD83D\uDC2A','\uD83D\uDC2B','\uD83E\uDD92','\uD83E\uDD98','\uD83E\uDDAC','\uD83D\uDC03','\uD83D\uDC02','\uD83D\uDC04','\uD83D\uDC0E','\uD83D\uDC16','\uD83D\uDC0F','\uD83D\uDC11','\uD83E\uDD99','\uD83D\uDC10','\uD83E\uDD8C','\uD83D\uDC15','\uD83D\uDC29','\uD83E\uDDAE','\uD83D\uDC15\u200D\uD83E\uDDBA','\uD83D\uDC08',
      '\uD83D\uDC08\u200D\u2B1B','\uD83E\uDEB6','\uD83D\uDC13','\uD83E\uDD83','\uD83E\uDDA4','\uD83E\uDD9A','\uD83E\uDD9C','\uD83E\uDDA2','\uD83E\uDDA9','\uD83D\uDD4A\uFE0F','\uD83D\uDC07','\uD83E\uDD9D','\uD83E\uDDA8','\uD83E\uDDA1','\uD83E\uDDAB','\uD83E\uDDA6','\uD83E\uDDA5','\uD83D\uDC01','\uD83D\uDC00','\uD83D\uDC3F\uFE0F',
      '\uD83E\uDD94','\uD83D\uDC3E','\uD83D\uDC09','\uD83D\uDC32','\uD83E\uDDAD','\uD83E\uDD88',
      // Plants & nature
      '\uD83C\uDF35','\uD83C\uDF84','\uD83C\uDF32','\uD83C\uDF33','\uD83C\uDF34','\uD83E\uDEB5','🌱','\uD83C\uDF3F','\u2618\uFE0F','\uD83C\uDF40','\uD83C\uDF8D','\uD83C\uDF8B','\uD83C\uDF43','\uD83C\uDF42','\uD83C\uDF41','\uD83C\uDF44','\uD83C\uDF3E','\uD83D\uDC90','\uD83C\uDF37','\uD83C\uDF39',
      '\uD83E\uDD40','\uD83C\uDF3A','\uD83C\uDF38','\uD83C\uDF3C','\uD83C\uDF3B','\uD83E\uDEB7','\uD83E\uDEBB','\uD83E\uDEB4','\uD83E\uDEE7',
      // Sky & weather
      '\uD83C\uDF11','\uD83C\uDF12','\uD83C\uDF13','\uD83C\uDF14','\uD83C\uDF15','\uD83C\uDF16','\uD83C\uDF17','\uD83C\uDF18','\uD83C\uDF19','\uD83C\uDF1A','\uD83C\uDF1B','\uD83C\uDF1C','\u2600\uFE0F','\uD83C\uDF1D','\uD83C\uDF1E','\uD83E\uDE90','⭐','\uD83C\uDF1F','\uD83D\uDCAB','✨',
      '\u26A1','🔥','\uD83D\uDCA5','\u2604\uFE0F','\u2744\uFE0F','\uD83C\uDF08','\u2601\uFE0F','\u26C5','\uD83C\uDF24\uFE0F','\uD83C\uDF25\uFE0F','\uD83C\uDF26\uFE0F','\uD83C\uDF27\uFE0F','\u26C8\uFE0F','\uD83C\uDF29\uFE0F','\uD83C\uDF28\uFE0F','\uD83C\uDF0A','\uD83D\uDCA7','\uD83D\uDCA6','\u2614','\uD83C\uDF00','\uD83C\uDF2A\uFE0F','\uD83C\uDF2B\uFE0F',
    ],
  },
  {
    id: 'food',
    label: 'Food & Drink',
    emoji: '\uD83C\uDF54',
    emojis: [
      // Fruits
      '\uD83C\uDF4E','\uD83C\uDF4F','\uD83C\uDF50','\uD83C\uDF4A','\uD83C\uDF4B','\uD83C\uDF4B\u200D\uD83D\uDFE9','\uD83C\uDF4C','\uD83C\uDF49','\uD83C\uDF47','\uD83C\uDF53','\uD83E\uDED0','\uD83C\uDF48','\uD83C\uDF52','\uD83C\uDF51','\uD83E\uDD6D','\uD83C\uDF4D','\uD83E\uDD65','\uD83E\uDD5D',
      // Vegetables
      '\uD83C\uDF45','\uD83C\uDF46','\uD83E\uDD51','\uD83E\uDEDB','\uD83E\uDD66','\uD83E\uDD6C','\uD83E\uDD52','\uD83C\uDF36\uFE0F','\uD83E\uDED1','\uD83C\uDF3D','\uD83E\uDD55','\uD83E\uDED2','\uD83E\uDDC4','\uD83E\uDDC5','\uD83E\uDD54','\uD83C\uDF60','\uD83E\uDEDA','\uD83E\uDED8',
      // Prepared food
      '\uD83C\uDF5E','\uD83E\uDD50','\uD83E\uDD56','\uD83E\uDED3','\uD83E\uDD68','\uD83E\uDD6F','\uD83E\uDD5E','\uD83E\uDDC7','\uD83E\uDDC0','\uD83C\uDF56','\uD83C\uDF57','\uD83E\uDD69','\uD83E\uDD53','\uD83C\uDF54','\uD83C\uDF5F','\uD83C\uDF55','\uD83C\uDF2D','\uD83E\uDD6A','\uD83C\uDF2E','\uD83C\uDF2F',
      '\uD83E\uDED4','\uD83E\uDD59','\uD83E\uDDC6','\uD83E\uDD5A','\uD83C\uDF73','\uD83E\uDD58','\uD83E\uDED5','\uD83C\uDF72','\uD83E\uDD63','\uD83E\uDD57','\uD83C\uDF7F','\uD83E\uDDC8','\uD83E\uDDC2','\uD83E\uDD6B',
      // Asian food
      '\uD83C\uDF71','\uD83C\uDF58','\uD83C\uDF59','\uD83C\uDF5A','\uD83C\uDF5B','\uD83C\uDF5C','\uD83C\uDF5D','\uD83C\uDF63','\uD83C\uDF64','\uD83C\uDF65','\uD83E\uDD6E','\uD83C\uDF62','\uD83E\uDDC1','\uD83E\uDD5F','\uD83E\uDD60','\uD83E\uDD61',
      // Desserts & sweets
      '\uD83C\uDF66','\uD83C\uDF67','\uD83C\uDF68','\uD83C\uDF69','\uD83C\uDF6A','\uD83C\uDF82','\uD83C\uDF70','\uD83E\uDDC1','\uD83E\uDD67','\uD83C\uDF6B','\uD83C\uDF6C','\uD83C\uDF6D','\uD83C\uDF6E','\uD83C\uDF6F',
      // Drinks
      '\uD83C\uDF7C','\uD83E\uDD5B','\u2615','\uD83E\uDED6','\uD83C\uDF75','\uD83E\uDDC3','\uD83E\uDD64','\uD83E\uDDCB','\uD83E\uDED9','\uD83C\uDF76','\uD83C\uDF7A','\uD83C\uDF7B','\uD83E\uDD42','\uD83C\uDF77','\uD83E\uDD43','\uD83C\uDF78','\uD83C\uDF79','\uD83C\uDF7E','\uD83E\uDDCA','\uD83E\uDED7',
      // Utensils
      '\uD83E\uDD44','\uD83C\uDF74','\uD83C\uDF7D\uFE0F','\uD83E\uDD62','\uD83E\uDDD1\u200D\uD83C\uDF73',
    ],
  },
  {
    id: 'activity',
    label: 'Activity & Sports',
    emoji: '\u26BD',
    emojis: [
      '\u26BD','\uD83C\uDFC0','\uD83C\uDFC8','\u26BE','\uD83E\uDD4E','\uD83C\uDFBE','\uD83C\uDFD0','\uD83C\uDFC9','\uD83E\uDD4F','\uD83C\uDFB1','\uD83E\uDE80','\uD83C\uDFD3','\uD83C\uDFF8','\uD83C\uDFD2','\uD83E\uDD45','\u26F3','\uD83C\uDFF9','\uD83C\uDFA3','\uD83E\uDD3F','\uD83E\uDD4A',
      '\uD83E\uDD4B','\uD83C\uDFBD','\uD83D\uDEF9','\uD83D\uDEFC','\uD83D\uDEF7','\u26F8\uFE0F','\uD83E\uDD4C','\uD83C\uDFBF','\u26F7\uFE0F','\uD83C\uDFC2','\uD83E\uDE82',
      '\uD83C\uDFCB\uFE0F','\uD83E\uDD3C','\uD83E\uDD38','\u26F9\uFE0F','\uD83E\uDD3A','\uD83C\uDFC7','\uD83E\uDDD8','\uD83C\uDFC4','\uD83C\uDFCA','\uD83E\uDD3D','\uD83D\uDEA3','\uD83E\uDDD7','\uD83D\uDEB5','\uD83D\uDEB4',
      // Awards & events
      '🏆','🥇','🥈','🥉','\uD83C\uDFC5','\uD83C\uDF96\uFE0F','\uD83C\uDF97\uFE0F','\uD83C\uDFAB','\uD83C\uDF9F\uFE0F','\uD83C\uDFAA','\uD83E\uDD39','\uD83C\uDFAD','\uD83E\uDE70',
      // Arts & music
      '\uD83C\uDFA8','\uD83D\uDD8C\uFE0F','\uD83D\uDD8D\uFE0F','\uD83C\uDFAC','\uD83C\uDFA4','\uD83C\uDFA7','\uD83C\uDFBC','\uD83C\uDFB5','\uD83C\uDFB6','\uD83C\uDF99\uFE0F','\uD83C\uDF9A\uFE0F','\uD83C\uDF9B\uFE0F','\uD83D\uDCFB',
      '\uD83C\uDFB7','\uD83E\uDE97','\uD83C\uDFB8','\uD83C\uDFB9','\uD83C\uDFBA','\uD83C\uDFBB','\uD83E\uDE95','\uD83E\uDD41','\uD83E\uDE98','\uD83E\uDE87','\uD83E\uDE88',
      // Games
      '\uD83C\uDFB2','♟\uFE0F','🎯','\uD83C\uDFB3','\uD83C\uDFAE','\uD83D\uDD79\uFE0F','\uD83C\uDFB0','\uD83E\uDDE9','\uD83E\uDE84','\uD83C\uDFAD','\uD83E\uDE85','\uD83E\uDEA9','\uD83E\uDE86',
    ],
  },
  {
    id: 'travel',
    label: 'Travel & Places',
    emoji: '🚀',
    emojis: [
      '\uD83D\uDE97','\uD83D\uDE95','\uD83D\uDE99','\uD83D\uDE8C','\uD83D\uDE8E','\uD83C\uDFCE\uFE0F','\uD83D\uDE93','\uD83D\uDE91','\uD83D\uDE92','\uD83D\uDE90','\uD83D\uDEFB','\uD83D\uDE9A','\uD83D\uDE9B','\uD83D\uDE9C','\uD83D\uDEF5','\uD83C\uDFCD\uFE0F','\uD83D\uDEFA','\uD83D\uDEB2','\uD83D\uDEF4','\uD83D\uDEF9',
      '\uD83D\uDEFC','\uD83D\uDEA8','\uD83D\uDE94','\uD83D\uDE8D','\uD83D\uDE98','\uD83D\uDE96','\uD83D\uDEDE','\uD83D\uDEE3\uFE0F','\uD83D\uDEE4\uFE0F','\u26FD','\uD83D\uDEA7','\u2693','\u26F5','\uD83D\uDEF6','\uD83D\uDEA4','\uD83D\uDEE5\uFE0F','\uD83D\uDEF3\uFE0F','\u26F4\uFE0F','\uD83D\uDEA2',
      '\u2708\uFE0F','\uD83D\uDEE9\uFE0F','\uD83D\uDEEB','\uD83D\uDEEC','\uD83E\uDE82','\uD83D\uDCBA','\uD83D\uDE81','\uD83D\uDE9F','\uD83D\uDEA0','\uD83D\uDEA1','\uD83D\uDEF0\uFE0F','🚀','\uD83D\uDEF8',
      // Globe & maps
      '\uD83C\uDF0D','\uD83C\uDF0E','\uD83C\uDF0F','\uD83D\uDDFA\uFE0F','\uD83E\uDDED','\uD83C\uDFD4\uFE0F','\u26F0\uFE0F','\uD83C\uDF0B','\uD83D\uDDFB','\uD83C\uDFD5\uFE0F','\uD83C\uDFD6\uFE0F','\uD83C\uDFDC\uFE0F','\uD83C\uDFDD\uFE0F','\uD83C\uDFDE\uFE0F',
      // Buildings
      '\uD83C\uDFDF\uFE0F','\uD83C\uDFDB\uFE0F','\uD83C\uDFD7\uFE0F','\uD83E\uDDF1','\uD83E\uDEA8','\uD83E\uDEB5','\uD83D\uDED6','\uD83C\uDFD8\uFE0F','\uD83C\uDFDA\uFE0F','\uD83C\uDFE0','\uD83C\uDFE1','\uD83C\uDFE2','\uD83C\uDFE3','\uD83C\uDFE4','\uD83C\uDFE5','\uD83C\uDFE6','\uD83C\uDFE8','\uD83C\uDFE9','\uD83C\uDFEA',
      '\uD83C\uDFEB','\uD83C\uDFEC','\uD83C\uDFED','\uD83C\uDFEF','\uD83C\uDFF0','\uD83D\uDC92','\uD83D\uDDFC','\uD83D\uDDFD','\u26EA','\uD83D\uDD4C','\uD83D\uDED5','\uD83D\uDD4D','\u26E9\uFE0F','\uD83D\uDD4B',
      // Scenes
      '\u26F2','\u26FA','\uD83C\uDF01','\uD83C\uDF03','\uD83C\uDFD9\uFE0F','\uD83C\uDF04','\uD83C\uDF05','\uD83C\uDF06','\uD83C\uDF07','\uD83C\uDF09','\uD83C\uDF86','\uD83C\uDF87','\uD83C\uDF91','\uD83D\uDDFE','\uD83C\uDFA0','\uD83D\uDEDD','\uD83C\uDFA1','\uD83C\uDFA2','\uD83D\uDC88','\uD83C\uDFAA',
    ],
  },
  {
    id: 'objects',
    label: 'Objects',
    emoji: '💡',
    emojis: [
      // Tech
      '\u231A','\uD83D\uDCF1','\uD83D\uDCF2','\uD83D\uDCBB','\u2328\uFE0F','\uD83D\uDDA5\uFE0F','\uD83D\uDDA8\uFE0F','\uD83D\uDDB1\uFE0F','\uD83D\uDDB2\uFE0F','\uD83D\uDCBD','\uD83D\uDCBE','\uD83D\uDCBF','\uD83D\uDCC0','\uD83E\uDDEE',
      '\uD83D\uDCF7','📸','\uD83D\uDCF9','\uD83C\uDFA5','\uD83D\uDCFD\uFE0F','\uD83C\uDF9E\uFE0F','\uD83D\uDCDE','\u260E\uFE0F','\uD83D\uDCDF','\uD83D\uDCE0','\uD83D\uDCFA','\uD83D\uDCFB',
      // Time
      '\uD83E\uDDED','⏱\uFE0F','\u23F2\uFE0F','\u23F0','\uD83D\uDD70\uFE0F','\u231B','\u23F3',
      // Money & business
      '\uD83D\uDCB0','\uD83D\uDCB4','\uD83D\uDCB5','\uD83D\uDCB6','\uD83D\uDCB7','\uD83D\uDCB8','\uD83D\uDCB3','\uD83E\uDE99','\uD83D\uDCB9','📈','\uD83D\uDCC9','\uD83D\uDCCA','\uD83E\uDDFE','\uD83D\uDCB1',
      // Stationery
      '\uD83D\uDCCB','\uD83D\uDCC1','\uD83D\uDCC2','\uD83D\uDDC2\uFE0F','\uD83D\uDCC5','\uD83D\uDCC6','\uD83D\uDDD3\uFE0F','\uD83D\uDCC7','\uD83D\uDCCC','\uD83D\uDCCD','\u2702\uFE0F','\uD83D\uDDC3\uFE0F','\uD83D\uDDC4\uFE0F','\uD83D\uDDD1\uFE0F','📝','✏\uFE0F','\uD83D\uDD8A\uFE0F','\uD83D\uDD8B\uFE0F','\uD83D\uDD8C\uFE0F','\uD83D\uDD8D\uFE0F',
      '\uD83D\uDCCE','\uD83D\uDD16','\uD83D\uDCD0','\uD83D\uDCCF','\uD83D\uDDD2\uFE0F','\uD83D\uDCD3','\uD83D\uDCD4','\uD83D\uDCD2','\uD83D\uDCD5','\uD83D\uDCD7','\uD83D\uDCD8','\uD83D\uDCD9','\uD83D\uDCDA','\uD83D\uDCD6','\uD83D\uDD17',
      // Security
      '🔒','\uD83D\uDD13','\uD83D\uDD0F','🔐','\uD83D\uDD11','\uD83D\uDDDD\uFE0F',
      // Tools
      '\uD83D\uDD28','\uD83E\uDE93','\u26CF\uFE0F','\u2692\uFE0F','\uD83D\uDEE0\uFE0F','\uD83D\uDDE1\uFE0F','\u2694\uFE0F','🛡\uFE0F','\uD83D\uDD27','\uD83D\uDD29','\u2699\uFE0F','\uD83D\uDDDC\uFE0F','\u26D3\uFE0F','\uD83E\uDDF2','\uD83D\uDD2B','\uD83D\uDCA3','\uD83E\uDE83','\uD83E\uDE9A','\uD83E\uDDF0','\uD83E\uDE9C',
      // Science & medical
      '\uD83E\uDDEA','\uD83E\uDDEB','\uD83E\uDDEC','\uD83D\uDD2D','\uD83D\uDD2C','\uD83E\uDE7A','\uD83D\uDC8A','\uD83D\uDC89','\uD83E\uDE79','\uD83E\uDE7C','\uD83E\uDE7B','\uD83E\uDE78',
      // Household
      '\uD83E\uDEA4','\uD83E\uDEA3','\uD83E\uDDF4','\uD83E\uDE92','\uD83E\uDDF9','\uD83E\uDDFA','\uD83E\uDDFB','\uD83E\uDDFC','\uD83E\uDEE7','\uD83E\uDEA5','\uD83E\uDDFD','\uD83E\uDE9E','\uD83E\uDDF8','\uD83E\uDE86','\uD83E\uDDEF','\uD83E\uDE91','\uD83D\uDECB\uFE0F','\uD83D\uDECF\uFE0F','\uD83D\uDEAA','\uD83E\uDE9F',
      '\uD83E\uDE9E','\uD83E\uDDF3','\uD83E\uDDF8','\uD83E\uDE86','\uD83D\uDCE1','\uD83D\uDD0B','\uD83D\uDD0C','💡','\uD83D\uDD26','\uD83D\uDD6F\uFE0F','\uD83E\uDE94',
      // Mail & communication
      '\u2709\uFE0F','\uD83D\uDCE7','\uD83D\uDCE8','\uD83D\uDCE9','\uD83D\uDCE4','\uD83D\uDCE5','\uD83D\uDCE6','\uD83D\uDCEB','\uD83D\uDCEA','\uD83D\uDCEC','\uD83D\uDCED','\uD83D\uDCEE',
      '\uD83D\uDCF0','\uD83D\uDDDE\uFE0F','\uD83D\uDCD1','\uD83C\uDFF7\uFE0F',
    ],
  },
  {
    id: 'symbols',
    label: 'Symbols & Hearts',
    emoji: '❤\uFE0F',
    emojis: [
      // Hearts
      '❤\uFE0F','\uD83E\uDDE1','\uD83D\uDC9B','💚','\uD83D\uDC99','\uD83D\uDC9C','\uD83D\uDDA4','\uD83E\uDD0D','\uD83E\uDD0E','❤\uFE0F\u200D🔥','❤\uFE0F\u200D\uD83E\uDE79','\uD83D\uDC94','\uD83D\uDC95','\uD83D\uDC9E','\uD83D\uDC93','\uD83D\uDC97','\uD83D\uDC96','\uD83D\uDC98','\uD83D\uDC9D','\uD83D\uDC9F',
      '\u2665\uFE0F','\uD83E\uDE77','\uD83E\uDE75','\uD83E\uDE76',
      // Arrows & UI
      '\u2B06\uFE0F','\u2197\uFE0F','\u27A1\uFE0F','\u2198\uFE0F','\u2B07\uFE0F','\u2199\uFE0F','\u2B05\uFE0F','\u2196\uFE0F','\u2195\uFE0F','\u2194\uFE0F','\u21A9\uFE0F','\u21AA\uFE0F','\u2934\uFE0F','\u2935\uFE0F',
      '🔄','\uD83D\uDD03','\uD83D\uDD19','\uD83D\uDD1A','\uD83D\uDD1B','\uD83D\uDD1C','\uD83D\uDD1D',
      // Common symbols
      '✅','\u274C','\u2753','\u2757','\u203C\uFE0F','\u2049\uFE0F','\uD83D\uDCAF','🔥','\uD83D\uDCA2','\uD83D\uDCA4','💬','\uD83D\uDC41\uFE0F\u200D\uD83D\uDDE8\uFE0F','\uD83D\uDCAD','\uD83D\uDDEF\uFE0F','\u2668\uFE0F',
      '\u26A0\uFE0F','\uD83D\uDEB8','\u26D4','\uD83D\uDEAB','\uD83D\uDEB7','\uD83D\uDEAF','\uD83D\uDEB3','\uD83D\uDEB1','\uD83D\uDD1E','\uD83D\uDCF5','\uD83D\uDEAD',
      '\u267B\uFE0F','\u2733\uFE0F','\u2747\uFE0F','\uD83D\uDD30','\u269C\uFE0F','\uD83D\uDD31','\uD83D\uDCDB','\uD83D\uDD05','\uD83D\uDD06',
      '\u2B55','\u2734\uFE0F','\uD83D\uDED1','\uD83C\uDD98','\uD83C\uDD94','\uD83C\uDD9A',
      '\uD83C\uDE01','\uD83C\uDE2F','\uD83C\uDE33','\uD83C\uDE35','\uD83C\uDE34','\uD83C\uDE32','\uD83C\uDE50','\uD83C\uDE39','\uD83C\uDE3A','\uD83C\uDE36','\uD83C\uDE1A','\uD83C\uDE38','\uD83C\uDE37\uFE0F','\u3299\uFE0F','\u3297\uFE0F','\uD83D\uDCAE',
      // Info signs
      '\uD83C\uDD70\uFE0F','\uD83C\uDD71\uFE0F','\uD83C\uDD8E','\uD83C\uDD91','\uD83C\uDD7E\uFE0F','\uD83C\uDD96','\uD83C\uDD97','\uD83C\uDD99','\uD83C\uDD92','🆕','\uD83C\uDD93',
      '#\uFE0F\u20E3','*\uFE0F\u20E3','0\uFE0F\u20E3','1\uFE0F\u20E3','2\uFE0F\u20E3','3\uFE0F\u20E3','4\uFE0F\u20E3','5\uFE0F\u20E3','6\uFE0F\u20E3','7\uFE0F\u20E3','8\uFE0F\u20E3','9\uFE0F\u20E3','\uD83D\uDD1F',
      '\uD83D\uDD22','\uD83D\uDD23','\uD83D\uDD24','\uD83D\uDD21','\uD83D\uDD20',
      // Media controls
      '\u25B6\uFE0F','\u23E9','\u23ED\uFE0F','\u23EF\uFE0F','\u25C0\uFE0F','\u23EA','\u23EE\uFE0F','\uD83D\uDD3C','\u23EB','\uD83D\uDD3D','\u23EC','\u23F8\uFE0F','\u23F9\uFE0F','\u23FA\uFE0F','\uD83C\uDFA6',
      '\uD83D\uDD07','\uD83D\uDD08','\uD83D\uDD09','\uD83D\uDD0A','\uD83D\uDCE2','\uD83D\uDCE3','\uD83D\uDD14','\uD83D\uDD15',
      // Zodiac
      '\u2648','\u2649','\u264A','\u264B','\u264C','\u264D','\u264E','\u264F','\u2650','\u2651','\u2652','\u2653','\u26CE',
      // Other
      '\u262E\uFE0F','\u271D\uFE0F','\u262A\uFE0F','\uD83D\uDD49\uFE0F','\u2638\uFE0F','\u2721\uFE0F','\uD83D\uDD2F','\uD83D\uDD4E','\u262F\uFE0F','\uD83D\uDED0','\u269B\uFE0F','\uD83C\uDF10','\uD83D\uDCA0','\uD83C\uDFE7','\uD83D\uDEBE','\u267F','\uD83C\uDD7F\uFE0F','\uD83D\uDED7',
      '\uD83D\uDEBA','\uD83D\uDEB9','\uD83D\uDEBC','\uD83D\uDEBB','\uD83D\uDEAE','🃏','\uD83C\uDC04','\u2660\uFE0F','\u2663\uFE0F','\u2665\uFE0F','\u2666\uFE0F','\uD83C\uDFB4',
      '\u2695\uFE0F','\u267E\uFE0F','\uD83D\uDD30','\u00A9\uFE0F','\u00AE\uFE0F','\u2122\uFE0F',
    ],
  },
  {
    id: 'flags',
    label: 'Flags',
    emoji: '\uD83C\uDFF3\uFE0F',
    emojis: [
      '\uD83C\uDFF3\uFE0F','\uD83C\uDFF4','\uD83C\uDFF4\u200D\u2620\uFE0F','\uD83C\uDFC1','\uD83D\uDEA9','\uD83C\uDF8C','\uD83C\uDFF3\uFE0F\u200D\uD83C\uDF08','\uD83C\uDFF3\uFE0F\u200D\u26A7\uFE0F',
      '\uD83C\uDDE6\uD83C\uDDEB','\uD83C\uDDE6\uD83C\uDDF1','\uD83C\uDDE9\uD83C\uDDFF','\uD83C\uDDE6\uD83C\uDDF8','\uD83C\uDDE6\uD83C\uDDE9','\uD83C\uDDE6\uD83C\uDDF4','\uD83C\uDDE6\uD83C\uDDEC','\uD83C\uDDE6\uD83C\uDDF7','\uD83C\uDDE6\uD83C\uDDF2','\uD83C\uDDE6\uD83C\uDDFA','\uD83C\uDDE6\uD83C\uDDF9','\uD83C\uDDE6\uD83C\uDDFF','\uD83C\uDDE7\uD83C\uDDF8','\uD83C\uDDE7\uD83C\uDDED','\uD83C\uDDE7\uD83C\uDDE9','\uD83C\uDDE7\uD83C\uDDE7',
      '\uD83C\uDDE7\uD83C\uDDFE','\uD83C\uDDE7\uD83C\uDDEA','\uD83C\uDDE7\uD83C\uDDFF','\uD83C\uDDE7\uD83C\uDDEF','\uD83C\uDDE7\uD83C\uDDF9','\uD83C\uDDE7\uD83C\uDDF4','\uD83C\uDDE7\uD83C\uDDE6','\uD83C\uDDE7\uD83C\uDDFC','\uD83C\uDDE7\uD83C\uDDF7','\uD83C\uDDE7\uD83C\uDDF3','\uD83C\uDDE7\uD83C\uDDEC','\uD83C\uDDE7\uD83C\uDDEB','\uD83C\uDDE7\uD83C\uDDEE','\uD83C\uDDE8\uD83C\uDDFB','\uD83C\uDDF0\uD83C\uDDED','\uD83C\uDDE8\uD83C\uDDF2',
      '\uD83C\uDDE8\uD83C\uDDE6','\uD83C\uDDE8\uD83C\uDDEB','\uD83C\uDDF9\uD83C\uDDE9','\uD83C\uDDE8\uD83C\uDDF1','\uD83C\uDDE8\uD83C\uDDF3','\uD83C\uDDE8\uD83C\uDDF4','\uD83C\uDDE8\uD83C\uDDF7','\uD83C\uDDE8\uD83C\uDDEE','\uD83C\uDDED\uD83C\uDDF7','\uD83C\uDDE8\uD83C\uDDFA','\uD83C\uDDE8\uD83C\uDDFE','\uD83C\uDDE8\uD83C\uDDFF','\uD83C\uDDE9\uD83C\uDDF0','\uD83C\uDDE9\uD83C\uDDEF','\uD83C\uDDE9\uD83C\uDDF2','\uD83C\uDDE9\uD83C\uDDF4',
      '\uD83C\uDDEA\uD83C\uDDE8','\uD83C\uDDEA\uD83C\uDDEC','\uD83C\uDDF8\uD83C\uDDFB','\uD83C\uDDEC\uD83C\uDDF6','\uD83C\uDDEA\uD83C\uDDF7','\uD83C\uDDEA\uD83C\uDDEA','\uD83C\uDDF8\uD83C\uDDFF','\uD83C\uDDEA\uD83C\uDDF9','\uD83C\uDDEB\uD83C\uDDEF','\uD83C\uDDEB\uD83C\uDDEE','\uD83C\uDDEB\uD83C\uDDF7','\uD83C\uDDEC\uD83C\uDDE6','\uD83C\uDDEC\uD83C\uDDF2','\uD83C\uDDEC\uD83C\uDDEA','\uD83C\uDDE9\uD83C\uDDEA','\uD83C\uDDEC\uD83C\uDDED',
      '\uD83C\uDDEC\uD83C\uDDF7','\uD83C\uDDEC\uD83C\uDDE9','\uD83C\uDDEC\uD83C\uDDF9','\uD83C\uDDEC\uD83C\uDDF3','\uD83C\uDDEC\uD83C\uDDFC','\uD83C\uDDEC\uD83C\uDDFE','\uD83C\uDDED\uD83C\uDDF9','\uD83C\uDDED\uD83C\uDDF3','\uD83C\uDDED\uD83C\uDDF0','\uD83C\uDDED\uD83C\uDDFA','\uD83C\uDDEE\uD83C\uDDF8','\uD83C\uDDEE\uD83C\uDDF3','\uD83C\uDDEE\uD83C\uDDE9','\uD83C\uDDEE\uD83C\uDDF7','\uD83C\uDDEE\uD83C\uDDF6','\uD83C\uDDEE\uD83C\uDDEA',
      '\uD83C\uDDEE\uD83C\uDDF1','\uD83C\uDDEE\uD83C\uDDF9','\uD83C\uDDEF\uD83C\uDDF2','\uD83C\uDDEF\uD83C\uDDF5','\uD83C\uDDEF\uD83C\uDDF4','\uD83C\uDDF0\uD83C\uDDFF','\uD83C\uDDF0\uD83C\uDDEA','\uD83C\uDDF0\uD83C\uDDEE','\uD83C\uDDF0\uD83C\uDDF5','\uD83C\uDDF0\uD83C\uDDF7','\uD83C\uDDFD\uD83C\uDDF0','\uD83C\uDDF0\uD83C\uDDFC','\uD83C\uDDF0\uD83C\uDDEC','\uD83C\uDDF1\uD83C\uDDE6','\uD83C\uDDF1\uD83C\uDDFB','\uD83C\uDDF1\uD83C\uDDE7',
      '\uD83C\uDDF1\uD83C\uDDF8','\uD83C\uDDF1\uD83C\uDDF7','\uD83C\uDDF1\uD83C\uDDFE','\uD83C\uDDF1\uD83C\uDDEE','\uD83C\uDDF1\uD83C\uDDF9','\uD83C\uDDF1\uD83C\uDDFA','\uD83C\uDDF2\uD83C\uDDF4','\uD83C\uDDF2\uD83C\uDDEC','\uD83C\uDDF2\uD83C\uDDFC','\uD83C\uDDF2\uD83C\uDDFE','\uD83C\uDDF2\uD83C\uDDFB','\uD83C\uDDF2\uD83C\uDDF1','\uD83C\uDDF2\uD83C\uDDF9','\uD83C\uDDF2\uD83C\uDDED','\uD83C\uDDF2\uD83C\uDDF7','\uD83C\uDDF2\uD83C\uDDFA',
      '\uD83C\uDDF2\uD83C\uDDFD','\uD83C\uDDEB\uD83C\uDDF2','\uD83C\uDDF2\uD83C\uDDE9','\uD83C\uDDF2\uD83C\uDDE8','\uD83C\uDDF2\uD83C\uDDF3','\uD83C\uDDF2\uD83C\uDDEA','\uD83C\uDDF2\uD83C\uDDE6','\uD83C\uDDF2\uD83C\uDDFF','\uD83C\uDDF2\uD83C\uDDF2','\uD83C\uDDF3\uD83C\uDDE6','\uD83C\uDDF3\uD83C\uDDF7','\uD83C\uDDF3\uD83C\uDDF5','\uD83C\uDDF3\uD83C\uDDF1','\uD83C\uDDF3\uD83C\uDDFF','\uD83C\uDDF3\uD83C\uDDEE','\uD83C\uDDF3\uD83C\uDDEA',
      '\uD83C\uDDF3\uD83C\uDDEC','\uD83C\uDDF2\uD83C\uDDF0','\uD83C\uDDF3\uD83C\uDDF4','\uD83C\uDDF4\uD83C\uDDF2','\uD83C\uDDF5\uD83C\uDDF0','\uD83C\uDDF5\uD83C\uDDFC','\uD83C\uDDF5\uD83C\uDDF8','\uD83C\uDDF5\uD83C\uDDE6','\uD83C\uDDF5\uD83C\uDDEC','\uD83C\uDDF5\uD83C\uDDFE','\uD83C\uDDF5\uD83C\uDDEA','\uD83C\uDDF5\uD83C\uDDED','\uD83C\uDDF5\uD83C\uDDF1','\uD83C\uDDF5\uD83C\uDDF9','\uD83C\uDDF5\uD83C\uDDF7','\uD83C\uDDF6\uD83C\uDDE6',
      '\uD83C\uDDF7\uD83C\uDDF4','\uD83C\uDDF7\uD83C\uDDFA','\uD83C\uDDF7\uD83C\uDDFC','\uD83C\uDDF0\uD83C\uDDF3','\uD83C\uDDF1\uD83C\uDDE8','\uD83C\uDDFB\uD83C\uDDE8','\uD83C\uDDFC\uD83C\uDDF8','\uD83C\uDDF8\uD83C\uDDF2','\uD83C\uDDF8\uD83C\uDDF9','\uD83C\uDDF8\uD83C\uDDE6','\uD83C\uDDF8\uD83C\uDDF3','\uD83C\uDDF7\uD83C\uDDF8','\uD83C\uDDF8\uD83C\uDDE8','\uD83C\uDDF8\uD83C\uDDF1','\uD83C\uDDF8\uD83C\uDDEC','\uD83C\uDDF8\uD83C\uDDF0',
      '\uD83C\uDDF8\uD83C\uDDEE','\uD83C\uDDF8\uD83C\uDDE7','\uD83C\uDDF8\uD83C\uDDF4','\uD83C\uDDFF\uD83C\uDDE6','\uD83C\uDDF8\uD83C\uDDF8','\uD83C\uDDEA\uD83C\uDDF8','\uD83C\uDDF1\uD83C\uDDF0','\uD83C\uDDF8\uD83C\uDDE9','\uD83C\uDDF8\uD83C\uDDF7','\uD83C\uDDF8\uD83C\uDDEA','\uD83C\uDDE8\uD83C\uDDED','\uD83C\uDDF8\uD83C\uDDFE','\uD83C\uDDF9\uD83C\uDDFC','\uD83C\uDDF9\uD83C\uDDEF','\uD83C\uDDF9\uD83C\uDDFF','\uD83C\uDDF9\uD83C\uDDED',
      '\uD83C\uDDF9\uD83C\uDDF1','\uD83C\uDDF9\uD83C\uDDEC','\uD83C\uDDF9\uD83C\uDDF4','\uD83C\uDDF9\uD83C\uDDF9','\uD83C\uDDF9\uD83C\uDDF3','\uD83C\uDDF9\uD83C\uDDF7','\uD83C\uDDF9\uD83C\uDDF2','\uD83C\uDDFA\uD83C\uDDEC','\uD83C\uDDFA\uD83C\uDDE6','\uD83C\uDDE6\uD83C\uDDEA','\uD83C\uDDEC\uD83C\uDDE7','\uD83C\uDFF4\uDB40\uDC67\uDB40\uDC62\uDB40\uDC65\uDB40\uDC6E\uDB40\uDC67\uDB40\uDC7F','\uD83C\uDFF4\uDB40\uDC67\uDB40\uDC62\uDB40\uDC73\uDB40\uDC63\uDB40\uDC74\uDB40\uDC7F','\uD83C\uDFF4\uDB40\uDC67\uDB40\uDC62\uDB40\uDC77\uDB40\uDC6C\uDB40\uDC73\uDB40\uDC7F','\uD83C\uDDFA\uD83C\uDDF8','\uD83C\uDDFA\uD83C\uDDFE',
      '\uD83C\uDDFA\uD83C\uDDFF','\uD83C\uDDFB\uD83C\uDDFA','\uD83C\uDDFB\uD83C\uDDEA','\uD83C\uDDFB\uD83C\uDDF3','\uD83C\uDDFE\uD83C\uDDEA','\uD83C\uDDFF\uD83C\uDDF2','\uD83C\uDDFF\uD83C\uDDFC',
    ],
  },
];

// ── Emoji keyword map for search ─────────────────────────────────
// Maps keywords to emojis so you can search "fire" to find 🔥, etc.
const EMOJI_KEYWORDS: Record<string, string[]> = {
  '\uD83D\uDE00': ['grin','happy','smile'], '\uD83D\uDE03': ['happy','smile'], '\uD83D\uDE04': ['happy','smile','laugh'], '\uD83D\uDE01': ['grin','happy'],
  '\uD83D\uDE06': ['laugh','happy'], '\uD83D\uDE05': ['sweat','nervous','laugh'], '\uD83E\uDD23': ['rofl','laugh','lol'], '\uD83D\uDE02': ['laugh','cry','lol','tears','joy'],
  '\uD83D\uDE42': ['smile','slight'], '\uD83D\uDE43': ['upside','sarcasm'], '\uD83D\uDE09': ['wink'], '\uD83D\uDE0A': ['blush','smile','happy'],
  '\uD83D\uDE07': ['angel','innocent','halo'], '\uD83E\uDD70': ['love','hearts','adore'], '\uD83D\uDE0D': ['love','heart eyes'], '\uD83E\uDD29': ['star','excited','wow'],
  '\uD83D\uDE18': ['kiss','love'], '\uD83D\uDE0B': ['yum','delicious','tasty'], '\uD83D\uDE1B': ['tongue'], '\uD83D\uDE1C': ['wink','tongue','silly'],
  '\uD83E\uDD2A': ['crazy','silly','zany'], '\uD83E\uDD11': ['money','rich','dollar'], '\uD83E\uDD17': ['hug'], '\uD83E\uDD14': ['think','hmm','wonder'],
  '\uD83E\uDD10': ['zip','quiet','shut'], '\uD83E\uDD28': ['raised eyebrow','suspicious'], '\uD83D\uDE10': ['neutral','meh'], '\uD83D\uDE0F': ['smirk'],
  '\uD83D\uDE12': ['unamused','meh'], '\uD83D\uDE44': ['eye roll','whatever'], '\uD83D\uDE2C': ['grimace','awkward','yikes'],
  '\uD83D\uDE0C': ['relieved','calm'], '\uD83D\uDE14': ['sad','pensive'], '\uD83D\uDE2A': ['sleepy'], '\uD83E\uDD24': ['drool'],
  '\uD83D\uDE34': ['sleep','zzz'], '\uD83D\uDE37': ['mask','sick'], '\uD83E\uDD12': ['sick','fever'], '\uD83E\uDD15': ['hurt','injury'],
  '\uD83E\uDD22': ['nauseous','sick'], '\uD83E\uDD2E': ['vomit','sick'], '\uD83E\uDD75': ['hot','sweating'], '\uD83E\uDD76': ['cold','freezing'],
  '\uD83E\uDD74': ['drunk','woozy'], '\uD83D\uDE35': ['dizzy'], '\uD83E\uDD2F': ['mind blown','explode','shocked'], '\uD83E\uDD20': ['cowboy'],
  '\uD83E\uDD73': ['party','celebrate'], '\uD83D\uDE0E': ['cool','sunglasses'], '\uD83E\uDD13': ['nerd','geek'], '\uD83D\uDE15': ['confused'],
  '\uD83D\uDE1F': ['worried'], '\uD83D\uDE2E': ['surprised','oh'], '\uD83D\uDE2F': ['surprised'], '\uD83D\uDE32': ['astonished','shocked'],
  '\uD83D\uDE33': ['flushed','embarrassed'], '\uD83E\uDD7A': ['pleading','puppy eyes'], '\uD83E\uDD79': ['holding back tears','proud'],
  '\uD83D\uDE22': ['cry','sad'], '\uD83D\uDE2D': ['sob','cry','bawling'], '\uD83D\uDE31': ['scream','scared','horror'],
  '\uD83D\uDE24': ['angry','frustrated','steam'], '\uD83D\uDE21': ['angry','mad','rage'], '\uD83D\uDE20': ['angry'],
  '\uD83E\uDD2C': ['swearing','angry','curse'], '\uD83D\uDE08': ['devil','evil'], '\uD83D\uDC7F': ['devil','angry'],
  '\uD83D\uDC80': ['skull','dead','rip'], '\u2620\uFE0F': ['skull','death','danger'], '\uD83D\uDCA9': ['poop','shit'],
  '\uD83E\uDD21': ['clown'], '\uD83D\uDC7B': ['ghost','boo'], '\uD83D\uDC7D': ['alien'], '🤖': ['robot','bot'],
  '\uD83E\uDEE0': ['melting','melt'], '\uD83E\uDEE1': ['salute'], '\uD83E\uDEE3': ['peeking'], '\uD83E\uDEE2': ['oops'],
  '\uD83D\uDE2E\u200D\uD83D\uDCA8': ['sigh','exhale','relief'], '\uD83D\uDE36\u200D\uD83C\uDF2B\uFE0F': ['fog','hidden'],
  '\uD83D\uDC4D': ['thumbs up','yes','ok','good','like'], '\uD83D\uDC4E': ['thumbs down','no','bad','dislike'],
  '\uD83D\uDC4F': ['clap','applause','bravo'], '\uD83D\uDE4C': ['raise','hooray','praise','celebrate'],
  '\uD83E\uDD1D': ['handshake','deal','agree'], '\uD83D\uDE4F': ['pray','please','thanks','namaste','hope'],
  '\u270A': ['fist','solidarity','power'], '\uD83D\uDC4A': ['punch','fist bump'], '\uD83D\uDCAA': ['strong','muscle','flex','bicep'],
  '\uD83D\uDC40': ['eyes','look','see','watching'], '\uD83E\uDEF6': ['heart hands','love'],
  '\uD83E\uDEF0': ['pinch','money','snap'], '\uD83E\uDD0C': ['pinch','italian','chef kiss'],
  '\u270C\uFE0F': ['peace','victory'], '\uD83E\uDD1E': ['fingers crossed','luck','hope'],
  '\uD83E\uDD18': ['rock','metal'], '\uD83E\uDD19': ['call me','hang loose','shaka'],
  '❤\uFE0F': ['heart','love','red'], '\uD83E\uDDE1': ['heart','orange'], '\uD83D\uDC9B': ['heart','yellow'],
  '💚': ['heart','green','bch'], '\uD83D\uDC99': ['heart','blue'], '\uD83D\uDC9C': ['heart','purple'],
  '\uD83D\uDDA4': ['heart','black'], '\uD83E\uDD0D': ['heart','white'], '❤\uFE0F\u200D🔥': ['heart','fire','passion'],
  '\uD83D\uDC94': ['broken heart','sad'], '\uD83D\uDCAF': ['hundred','perfect','score'],
  '🔥': ['fire','hot','lit','flame'], '✨': ['sparkle','shine','magic','new'],
  '⭐': ['star'], '\uD83C\uDF1F': ['star','glow'], '\uD83D\uDCAB': ['star','dizzy'],
  '\u26A1': ['lightning','electric','zap','fast','bolt'], '\uD83D\uDCA5': ['boom','explosion','bang'],
  '🎉': ['party','celebrate','tada','congrats'], '\uD83C\uDF8A': ['confetti','celebrate'],
  '🎯': ['target','bullseye','goal'], '🏆': ['trophy','winner','champion','first'],
  '🚀': ['rocket','launch','moon','space','growth'], '\uD83C\uDF19': ['moon','night','crypto'],
  '\uD83D\uDCB0': ['money','bag','rich','cash','paid'], '\uD83D\uDCB5': ['money','dollar','cash','bill'],
  '\uD83D\uDCB8': ['money','fly','spending','expensive'], '\uD83E\uDE99': ['coin','bitcoin','bch','crypto','token'],
  '📈': ['chart','up','growth','bullish','stonks'], '\uD83D\uDCC9': ['chart','down','bearish','crash'],
  '\uD83D\uDC8E': ['diamond','gem','precious','hands'], '\u26CF\uFE0F': ['mining','pickaxe','mine'],
  '\uD83D\uDD17': ['link','chain','blockchain','url'], '\uD83C\uDFE6': ['bank','finance'],
  '\uD83D\uDCB3': ['credit card','payment'], '\uD83D\uDCB9': ['chart','yen','growth'],
  '✅': ['check','done','yes','correct','approved'], '\u274C': ['cross','no','wrong','delete'],
  '\u26A0\uFE0F': ['warning','caution','alert'], '\uD83D\uDEAB': ['prohibited','no','banned','stop'],
  '\uD83D\uDED1': ['stop','halt'], '\u26D4': ['no entry','forbidden'],
  '\uD83D\uDC36': ['dog','puppy'], '\uD83D\uDC31': ['cat','kitty'], '\uD83D\uDC38': ['frog','pepe'],
  '\uD83D\uDC35': ['monkey'], '\uD83E\uDD8A': ['fox'], '\uD83D\uDC3B': ['bear'], '\uD83D\uDC3C': ['panda'],
  '\uD83E\uDD81': ['lion','king'], '\uD83D\uDC2F': ['tiger'], '\uD83D\uDC2E': ['cow','moo'],
  '\uD83D\uDC37': ['pig'], '\uD83E\uDD84': ['unicorn','magic'], '\uD83D\uDC0D': ['snake'],
  '\uD83D\uDC22': ['turtle','slow'], '\uD83E\uDD88': ['shark'], '\uD83D\uDC2C': ['dolphin'],
  '\uD83D\uDC1D': ['bee','honey'], '\uD83E\uDD8B': ['butterfly'], '\uD83D\uDC1E': ['ladybug','luck'],
  '\uD83C\uDF08': ['rainbow'], '\u2600\uFE0F': ['sun','sunny'], '\uD83C\uDF0A': ['wave','ocean','sea'],
  '\u2744\uFE0F': ['snow','cold','ice','winter'], '\u2601\uFE0F': ['cloud'],
  '\uD83C\uDF55': ['pizza'], '\uD83C\uDF54': ['burger','hamburger'], '\uD83C\uDF5F': ['fries','french fries'],
  '\uD83C\uDF7A': ['beer'], '\uD83C\uDF7B': ['cheers','beer','toast'], '\uD83E\uDD42': ['champagne','cheers','toast','celebrate'],
  '\u2615': ['coffee','cafe'], '\uD83C\uDF77': ['wine'], '\uD83E\uDDCB': ['boba','bubble tea'],
  '\uD83C\uDFAE': ['gaming','game','controller','play'], '\uD83C\uDFB2': ['dice','game','random','chance'],
  '\uD83C\uDFB5': ['music','note','song'], '\uD83C\uDFB6': ['music','notes','song'],
  '\uD83C\uDFA4': ['mic','sing','karaoke'], '\uD83C\uDFA7': ['headphones','music','listen'],
  '\uD83C\uDFB8': ['guitar','rock','music'], '\uD83C\uDFB9': ['piano','keyboard','music'],
  '\uD83D\uDCF1': ['phone','mobile','cell'], '\uD83D\uDCBB': ['laptop','computer'],
  '\uD83D\uDCF7': ['camera','photo'], '\uD83D\uDCF9': ['video','camera','record'],
  '🔒': ['lock','secure','private'], '\uD83D\uDD13': ['unlock','open'],
  '\uD83D\uDD11': ['key'], '\uD83D\uDDDD\uFE0F': ['key','old','secret'],
  '\uD83D\uDCE7': ['email','mail'], '📝': ['memo','note','write'],
  '\uD83D\uDCC5': ['calendar','date','schedule'], '\u23F0': ['alarm','clock','time'],
  '\uD83D\uDDFF': ['moai','stone','bruh'], '\uD83E\uDDE0': ['brain','smart','think'],
  '\uD83D\uDC41\uFE0F': ['eye','see','watch'], '\uD83D\uDC45': ['tongue','taste'],
  '\uD83E\uDD21': ['clown','fool'], '\uD83C\uDF83': ['pumpkin','halloween','jack'],
  '\uD83E\uDEE7': ['bubbles','soap'], '\uD83E\uDEB4': ['plant','potted'],
};

const RECENT_KEY = 'bchnostr:emoji-recent';
const MAX_RECENT = 30;

function getRecentEmojis(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  } catch {
    return [];
  }
}

function addRecentEmoji(emoji: string) {
  try {
    const recent = getRecentEmojis().filter(e => e !== emoji);
    recent.unshift(emoji);
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, MAX_RECENT)));
  } catch {}
}

// ── EmojiPicker component ─────────────────────────────────────────
interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export default function EmojiPicker({ onSelect, onClose }: EmojiPickerProps) {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState('smileys');
  const [recentEmojis, setRecentEmojis] = useState<string[]>(getRecentEmojis);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Auto-focus the search box
  useEffect(() => {
    setTimeout(() => searchRef.current?.focus(), 50);
  }, []);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  const handleSelect = useCallback((emoji: string) => {
    addRecentEmoji(emoji);
    setRecentEmojis(getRecentEmojis());
    onSelect(emoji);
  }, [onSelect]);

  // Build filtered / categorised list
  const displayEmojis = useMemo(() => {
    if (query.trim()) {
      const q = query.toLowerCase().trim();
      const results: string[] = [];
      const added = new Set<string>();

      // 1) Match against keyword map (highest quality results)
      for (const [emoji, keywords] of Object.entries(EMOJI_KEYWORDS)) {
        if (keywords.some(kw => kw.includes(q)) || emoji.includes(q)) {
          if (!added.has(emoji)) { results.push(emoji); added.add(emoji); }
        }
      }

      // 2) Also match category labels (e.g. "food" returns all food emojis)
      CATEGORIES.forEach(cat => {
        if (cat.id === 'recent') return;
        if (cat.label.toLowerCase().includes(q)) {
          cat.emojis.forEach(e => {
            if (!added.has(e)) { results.push(e); added.add(e); }
          });
        }
      });

      // 3) If still few results, also scan keywords more loosely
      if (results.length < 20 && q.length >= 2) {
        for (const [emoji, keywords] of Object.entries(EMOJI_KEYWORDS)) {
          if (added.has(emoji)) continue;
          if (keywords.some(kw => kw.startsWith(q) || q.startsWith(kw))) {
            results.push(emoji); added.add(emoji);
          }
        }
      }

      return results.slice(0, 120);
    }

    if (activeCategory === 'recent') {
      return recentEmojis.length > 0 ? recentEmojis : CATEGORIES[1].emojis.slice(0, 40);
    }

    return CATEGORIES.find(c => c.id === activeCategory)?.emojis ?? [];
  }, [query, activeCategory, recentEmojis]);

  return (
    <div className="absolute bottom-full mb-2 left-0 right-0 sm:left-0 sm:right-auto z-40 w-auto sm:w-[340px] bg-popover border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col"
      style={{ maxHeight: '380px' }}
    >
      {/* Search bar */}
      <div className="px-3 pt-3 pb-2 border-b border-border shrink-0">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <input
            ref={searchRef}
            value={query}
            onChange={e => { setQuery(e.target.value); if (e.target.value) setActiveCategory(''); }}
            placeholder="Search emoji…"
            className="w-full bg-muted rounded-lg pl-8 pr-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 placeholder:text-muted-foreground"
          />
          {query && (
            <button onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Category tabs */}
      {!query && (
        <div className="flex overflow-x-auto border-b border-border shrink-0 px-1 py-1 gap-0.5 scrollbar-hide">
          {CATEGORIES.map(cat => (
            <button
              key={cat.id}
              onClick={() => { setActiveCategory(cat.id); scrollRef.current?.scrollTo(0, 0); }}
              title={cat.label}
              className={`shrink-0 w-8 h-8 rounded-lg text-base flex items-center justify-center transition-colors ${
                activeCategory === cat.id
                  ? 'bg-primary/15 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              {cat.id === 'recent' ? <Clock className="w-4 h-4" /> : cat.emoji}
            </button>
          ))}
        </div>
      )}

      {/* Category label */}
      {!query && (
        <div className="px-3 py-1.5 shrink-0">
          <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
            {activeCategory === 'recent' && recentEmojis.length === 0
              ? 'No recent emoji yet'
              : CATEGORIES.find(c => c.id === activeCategory)?.label ?? ''}
          </p>
        </div>
      )}
      {query && (
        <div className="px-3 py-1.5 shrink-0">
          <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
            Search results
          </p>
        </div>
      )}

      {/* Emoji grid */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-2 pb-2"
      >
        <div className="grid grid-cols-7 sm:grid-cols-8 gap-0.5">
          {displayEmojis.map((emoji, i) => (
            <button
              key={`${emoji}-${i}`}
              onClick={() => handleSelect(emoji)}
              className="w-11 h-11 sm:w-9 sm:h-9 flex items-center justify-center text-2xl sm:text-xl rounded-lg hover:bg-muted transition-transform hover:scale-110 active:scale-95 active:bg-muted"
              title={emoji}
            >
              {emoji}
            </button>
          ))}
          {displayEmojis.length === 0 && (
            <div className="col-span-8 py-8 text-center text-muted-foreground text-sm">
              No emoji found
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

