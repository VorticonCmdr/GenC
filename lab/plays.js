// Scripted pads that take private ROMs from power-on into play. They hold
// no ROM data. lab/record.js turns them into recordings.
import { steps, wander } from './pads.js'

const start = (times) => Array.from({ length: times }, () => steps([110, ''], [10, 'start', 'start'])).flat()
const race = ['b', 'b', 'b', 'b+left', 'b+right', 'b+a', 'b+c', 'b+up']
// After a race: skip the high scores, then the attract race.
const again = steps([20, ''], [10, 'start', 'start'], [210, ''], [10, 'start', 'start'])

export const plays = [
  {
    name: 'combat-cars',
    sha1: '0c7ca93b412c8ab5753ae047de49a3e41271cc3b',
    reaches: 'three races on Beach Track 1: one player, two-player team, two-player team',
    frames: () => [
      ...start(6),
      ...wander(2080, 1, race),
      ...again,
      ...start(2),
      ...steps([160, ''], [6, 'right'], [44, '']),
      ...start(5),
      ...wander(2080, 5, race, race),
      ...again,
      ...start(7),
      ...wander(1500, 9, race, race),
    ],
  },
  {
    name: 'outrun',
    sha1: '95d2055ffd679ab19f0d4ca0af62a0d565bc258e',
    reaches: 'the drive from the start line',
    frames: () => [
      ...start(5),
      ...wander(4500, 2, ['b', 'b', 'b', 'b+left', 'b+right', 'b+up', 'c', 'a']),
    ],
  },
  {
    name: 'lemmings',
    sha1: '83aebf600069cf053282e813d3ab4910f586706e',
    reaches: 'Fun 1, solved with diggers, then Fun 2',
    frames: () => [
      ...start(6),
      // Pick the digger icon, return to the ledge and dig there. A few frames
      // earlier or later and there is a second hole, and one lemming too few.
      ...steps([242, ''], [15, 'right'], [4, ''], [39, 'down'], [5, ''], [8, 'c'], [22, ''], [37, 'up'], [6, '']),
      ...Array.from({ length: 40 }, () => steps([4, 'c'], [20, ''])).flat(),
      ...wander(1100, 3, ['left', 'right', 'up', 'down', 'c', 'c', '', 'left+c', 'right+c']),
      ...wander(2398, 4, ['left', 'right', 'up', 'c', '', 'left+c', 'right+c', 'a', 'b']),
    ],
  },
  {
    name: 'quackshot',
    sha1: 'ca02845fa49cd46ccb0a4023b91b10695573668e',
    reaches: 'Duckburg, the first level, for two lives',
    frames: () => [
      ...start(7),
      ...steps([300, '']),
      ...wander(5400, 8, ['right', 'right+c', 'right+b', 'right+a', 'right+c', 'b', 'right+b', 'c+b', 'left+c', 'down', 'up+b']),
    ],
  },
]
