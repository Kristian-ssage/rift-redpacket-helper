/** Limit the displayed label without changing the identity used for settlement. */
export function playerDisplayName(name: string): string {
  const flat = name.replace(/[\r\n\t]+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > 32 ? `${chars.slice(0, 31).join('')}…` : flat;
}

const CHAMPION_LABELS: Record<string, string> = {
  Sett: '腕豪', Jayce: '杰斯', Anivia: '冰鸟', Jhin: '烬', Xerath: '泽拉斯',
  Darius: '诺手', 'Lee Sin': '盲僧', Akali: '阿卡丽', Samira: '莎弥拉', Pantheon: '潘森',
  Briar: '贝蕾亚', Seraphine: '萨勒芬妮', Kennen: '凯南', 'Jarvan IV': '皇子',
  Yone: '永恩', Aphelios: '厄斐琉斯', 'Tahm Kench': '塔姆', Irelia: '刀妹',
  "Kha'Zix": '螳螂', Sivir: '轮子妈', Camille: '青钢影', Malphite: '石头人',
  Sylas: '塞拉斯', Zeri: '泽丽', Lulu: '璐璐',
};

export function championLabel(name: string): string {
  return Object.hasOwn(CHAMPION_LABELS, name) ? CHAMPION_LABELS[name]! : name;
}
