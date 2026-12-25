// Order matches the array stored in players.abilities.
export const abilities = [
  { id: 'japanese', name: '國文', group: '頭腦' }, { id: 'math', name: '數學', group: '頭腦' },
  { id: 'science', name: '理科', group: '頭腦' }, { id: 'social', name: '社會', group: '頭腦' },
  { id: 'english', name: '英文', group: '頭腦' }, { id: 'music', name: '音樂', group: '頭腦' },
  { id: 'art', name: '美術', group: '頭腦' },
  { id: 'looks', name: '外貌', group: '身體' }, { id: 'stamina', name: '體力', group: '身體' },
  { id: 'health', name: '健康', group: '身體' }, { id: 'speed', name: '速度', group: '身體' },
  { id: 'power', name: '力量', group: '身體' }, { id: 'arms', name: '腕力', group: '身體' },
  { id: 'legs', name: '腳力', group: '身體' },
  { id: 'love', name: 'LOVE', group: '其他' }, { id: 'fun', name: '趣味', group: '其他' },
  { id: 'h', name: 'H', group: '其他' },
];

export function abilityIndex(id: unknown): number {
  return abilities.findIndex(ability => ability.id === id);
}
