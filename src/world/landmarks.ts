import type { LandmarkDef } from './types';

// Exact ENU coordinates anchored to verified Milestone 1 LRT stations (origin = Siu Hong)
export const LANDMARKS: LandmarkDef[] = [
  {
    id: 'tm_pier',
    nameZh: '屯門碼頭',
    nameEn: 'Tuen Mun Ferry Pier',
    x: -1248,
    z: 4279,
    camOffset: [260, 140, 480],
    lookOffset: [-320, 45, -620],
  },
  {
    id: 'tm_centre',
    nameZh: '屯門市中心',
    nameEn: 'Tuen Mun Town Centre',
    x: -374,
    z: 2195,
    camOffset: [420, 220, 560],
    lookOffset: [-420, 60, -180],
  },
  {
    id: 'siu_hong',
    nameZh: '兆康',
    nameEn: 'Siu Hong',
    x: 0,
    z: 0,
    camOffset: [340, 175, 420],
    lookOffset: [-120, 20, -240],
  },
  {
    id: 'tsw',
    nameZh: '天水圍',
    nameEn: 'Tin Shui Wai',
    x: 2825,
    z: -4230,
    camOffset: [440, 220, 500],
    lookOffset: [-180, 25, -420],
  },
  {
    id: 'wetland',
    nameZh: '濕地公園',
    nameEn: 'Wetland Park',
    x: 2464,
    z: -6461,
    camOffset: [420, 175, -360],
    lookOffset: [-160, 10, 380],
  },
  {
    id: 'yuen_long',
    nameZh: '元朗總站',
    nameEn: 'Yuen Long Terminus',
    x: 5770,
    z: -3815,
    camOffset: [220, 82, 260],
    lookOffset: [-160, 8, -90],
  },
];
