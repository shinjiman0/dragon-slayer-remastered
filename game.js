(() => {
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');

  // Grid & Viewport settings
  const TILE_SIZE = 32;
  const VIEW_TILES = 16; // 16 * 32 = 512px
  const MAP_SIZE = 36;

  // Tile Types
  const T_FLOOR = 0;
  const T_WALL = 1;
  const T_BLOCK = 2; // Pushable with Ring or Kick spell
  const T_GRAVE = 3; // Spawns enemies

  // Item Definitions (1-item limit rule)
  const ITEMS = {
    sword: { id: 'sword', name: 'Dragon Slayer Sword', icon: '⚔️', color: '#7ee8fa', desc: '+15 Combat STR while held.' },
    ring:  { id: 'ring',  name: 'Power Ring',          icon: '💍', color: '#4ea8de', desc: 'Push blocks & your House!' },
    cross: { id: 'cross', name: 'Holy Crucifix',       icon: '✝️', color: '#ffe66d', desc: 'Monsters cannot touch you.' },
    gold:  { id: 'gold',  name: 'Gold Chest',          icon: '💰', color: '#f5b942', desc: 'Bring to House: +25 Max HP & Heal.' },
    orb:   { id: 'orb',   name: 'Power Orb',           icon: '🔮', color: '#c77dff', desc: 'Bring to House: +5 Base STR.' },
    crown: { id: 'crown', name: 'Royal Crown',         icon: '👑', color: '#ffd166', desc: 'Bring to House to win (4 needed).' }
  };

  // Magic Spells unlocked by EXP
  const SPELLS = [
    { id: 'map',   name: 'MAP',   exp: 40,  desc: 'View dungeon & crown radar' },
    { id: 'home',  name: 'HOME',  exp: 100, desc: 'Warp straight to your House' },
    { id: 'jump',  name: 'JUMP',  exp: 180, desc: 'Teleport to random floor tile' },
    { id: 'break', name: 'BREAK', exp: 260, desc: 'Shatter wall in front of you' },
    { id: 'kick',  name: 'KICK',  exp: 350, desc: 'Launch adjacent block forward' },
    { id: 'fly',   name: 'FLY',   exp: 500, desc: 'Walk through walls for 12 steps' }
  ];

  // Web Audio Synthesizer
  let muted = false;
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

  function playTone(freq, type, duration, vol = 0.1) {
    if (muted) return;
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  }

  const sfx = {
    step:    () => playTone(160, 'triangle', 0.05, 0.04),
    hit:     () => playTone(110, 'sawtooth', 0.14, 0.12),
    kill:    () => { playTone(320, 'square', 0.08); setTimeout(() => playTone(480, 'square', 0.14), 70); },
    pickup:  () => { playTone(520, 'sine', 0.08); setTimeout(() => playTone(780, 'sine', 0.12), 70); },
    deposit: () => { playTone(440, 'triangle', 0.1); setTimeout(() => playTone(660, 'triangle', 0.15), 90); },
    magic:   () => { playTone(600, 'sine', 0.15); setTimeout(() => playTone(900, 'sine', 0.2), 100); },
    steal:   () => { playTone(280, 'sawtooth', 0.12); setTimeout(() => playTone(180, 'sawtooth', 0.2), 100); },
    push:    () => playTone(95, 'square', 0.12, 0.09)
  };

  // Game State
  let state = {};

  function log(msg) {
    const el = document.getElementById('event-log');
    const div = document.createElement('div');
    div.className = 'log-entry';
    div.textContent = `> ${msg}`;
    el.prepend(div);
    if (el.children.length > 35) el.lastChild.remove();
  }

  function initGame() {
    const grid = Array.from({ length: MAP_SIZE }, () => Array(MAP_SIZE).fill(T_WALL));
    const explored = Array.from({ length: MAP_SIZE }, () => Array(MAP_SIZE).fill(false));

    // Carve connected rooms & corridors
    const rooms = [];
    for (let i = 0; i < 26; i++) {
      const w = 3 + Math.floor(Math.random() * 4);
      const h = 3 + Math.floor(Math.random() * 4);
      const x = 2 + Math.floor(Math.random() * (MAP_SIZE - w - 4));
      const y = 2 + Math.floor(Math.random() * (MAP_SIZE - h - 4));
      rooms.push({ x, y, w, h, cx: Math.floor(x + w / 2), cy: Math.floor(y + h / 2) });
      for (let ry = y; ry < y + h; ry++) {
        for (let rx = x; rx < x + w; rx++) {
          grid[ry][rx] = T_FLOOR;
        }
      }
    }

    // Connect room centers
    for (let i = 1; i < rooms.length; i++) {
      let { cx: x1, cy: y1 } = rooms[i - 1];
      let { cx: x2, cy: y2 } = rooms[i];
      while (x1 !== x2) {
        grid[y1][x1] = T_FLOOR;
        x1 += x2 > x1 ? 1 : -1;
      }
      while (y1 !== y2) {
        grid[y1][x1] = T_FLOOR;
        y1 += y2 > y1 ? 1 : -1;
      }
    }

    const startRoom = rooms[0];
    const house = { x: startRoom.cx, y: startRoom.cy };
    const player = {
      x: startRoom.cx,
      y: startRoom.cy + 1,
      dir: { x: 0, y: 1 },
      hp: 100,
      maxHp: 100,
      str: 10,
      exp: 0,
      heldItem: null,
      crownsReturned: 0,
      flySteps: 0
    };
    grid[player.y][player.x] = T_FLOOR;

    // Helper to pick open floor tile away from house
    const openTiles = [];
    for (let y = 1; y < MAP_SIZE - 1; y++) {
      for (let x = 1; x < MAP_SIZE - 1; x++) {
        if (grid[y][x] === T_FLOOR && (Math.abs(x - house.x) + Math.abs(y - house.y) > 3)) {
          openTiles.push({ x, y });
        }
      }
    }
    openTiles.sort(() => Math.random() - 0.5);

    const itemsOnMap = [];
    const placeItem = (type, nearStart = false) => {
      const pos = nearStart
        ? openTiles.find(t => Math.abs(t.x - house.x) + Math.abs(t.y - house.y) < 9) || openTiles.pop()
        : openTiles.pop();
      if (pos) {
        const idx = openTiles.indexOf(pos);
        if (idx > -1) openTiles.splice(idx, 1);
        itemsOnMap.push({ type, x: pos.x, y: pos.y });
      }
    };

    // Place essential items
    placeItem('sword', true);
    placeItem('ring', true);
    placeItem('cross', false);
    for (let i = 0; i < 4; i++) placeItem('crown', false);
    for (let i = 0; i < 8; i++) placeItem('gold', false);
    for (let i = 0; i < 6; i++) placeItem('orb', false);

    // Place pushable blocks and graves
    for (let i = 0; i < 16; i++) {
      const pos = openTiles.pop();
      if (pos) grid[pos.y][pos.x] = T_BLOCK;
    }
    const graves = [];
    for (let i = 0; i < 6; i++) {
      const pos = openTiles.pop();
      if (pos) {
        grid[pos.y][pos.x] = T_GRAVE;
        graves.push({ x: pos.x, y: pos.y, level: 1 });
      }
    }

    // Spawn initial monsters + 3-Headed Dragon Boss
    const enemies = [];
    for (let i = 0; i < 12; i++) {
      const pos = openTiles.pop();
      if (pos) enemies.push(createMonster(pos.x, pos.y, 1));
    }

    const bossRoom = rooms[rooms.length - 1];
    enemies.push({
      id: 'dragon',
      name: '3-Headed Dragon',
      x: bossRoom.cx,
      y: bossRoom.cy,
      hp: 260,
      maxHp: 260,
      str: 34,
      def: 12,
      exp: 500,
      isBoss: true,
      isGhost: false
    });

    state = {
      grid,
      explored,
      house,
      player,
      itemsOnMap,
      graves,
      enemies,
      killCount: 0,
      gameOver: false
    };

    revealFog();
    document.getElementById('event-log').innerHTML = '';
    log('Welcome to Dragon Slayer! Find the Sword nearby, then collect 4 Crowns.');
    updateHUD();
    render();
  }

  function createMonster(x, y, tier) {
    const roll = Math.random();
    if (roll < 0.22) {
      return { name: 'Phantom Ghost', x, y, hp: 18 + tier * 6, maxHp: 18 + tier * 6, str: 6 + tier * 2, def: 1, exp: 18 * tier, isBoss: false, isGhost: true };
    } else if (tier >= 2 && roll < 0.6) {
      return { name: 'Crimson Knight', x, y, hp: 45 + tier * 10, maxHp: 45 + tier * 10, str: 16 + tier * 3, def: 6, exp: 35 * tier, isBoss: false, isGhost: false };
    }
    return { name: 'Dungeon Slime', x, y, hp: 22 + tier * 8, maxHp: 22 + tier * 8, str: 8 + tier * 2, def: 2, exp: 15 * tier, isBoss: false, isGhost: false };
  }

  function revealFog() {
    const { x, y } = state.player;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < MAP_SIZE && ny < MAP_SIZE) {
          state.explored[ny][nx] = true;
        }
      }
    }
  }

  function getEffectiveStr() {
    return state.player.str + (state.player.heldItem === 'sword' ? 15 : 0);
  }

  function isTileOccupiedByEntity(x, y) {
    if (state.house.x === x && state.house.y === y) return true;
    if (state.enemies.some(e => e.x === x && e.y === y)) return true;
    if (state.itemsOnMap.some(i => i.x === x && i.y === y)) return true;
    return false;
  }

  function movePlayer(dx, dy) {
    if (state.gameOver || !document.getElementById('magic-overlay').classList.contains('hidden') || !document.getElementById('map-overlay').classList.contains('hidden')) {
      return;
    }

    const p = state.player;
    p.dir = { x: dx, y: dy };
    const nx = p.x + dx;
    const ny = p.y + dy;

    if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) return;

    // 1. Check Enemy Bump Combat
    const enemyIdx = state.enemies.findIndex(e => e.x === nx && e.y === ny);
    if (enemyIdx !== -1) {
      const enemy = state.enemies[enemyIdx];
      const dmg = Math.max(1, getEffectiveStr() - enemy.def);
      enemy.hp -= dmg;
      sfx.hit();
      log(`You strike ${enemy.name} for ${dmg} DMG!`);

      if (enemy.hp <= 0) {
        sfx.kill();
        p.exp += enemy.exp;
        state.killCount++;
        log(`${enemy.name} defeated! (+${enemy.exp} EXP)`);
        if (enemy.isBoss) {
          // Drop bonus crown when Dragon falls
          state.itemsOnMap.push({ type: 'crown', x: enemy.x, y: enemy.y });
          log('The Dragon dropped a Royal Crown!');
        }
        state.enemies.splice(enemyIdx, 1);
      } else {
        // Enemy counterattack (blocked by Cross unless Boss)
        if (p.heldItem === 'cross' && !enemy.isBoss) {
log(Holy Crucifix blocks ${enemy.name}'s counterattack!);
} else {
const eDmg = Math.max(1, enemy.str - Math.floor(p.str / 4));
p.hp -= eDmg;
log(${enemy.name} hits back for ${eDmg} DMG!);
}
}
endTurn();
return;
}
// 2. Check Pushing House with Power Ring
if (state.house.x === nx && state.house.y === ny) {
const hx = nx + dx, hy = ny + dy;
if (p.heldItem === 'ring' && hx > 0 && hy > 0 && hx < MAP_SIZE - 1 && hy < MAP_SIZE - 1 && state.grid[hy][hx] === T_FLOOR && !isTileOccupiedByEntity(hx, hy)) {
state.house.x = hx;
state.house.y = hy;
p.x = nx;
p.y = ny;
sfx.push();
log('Power Ring pushes your House forward!');
endTurn();
return;
} else {
// Enter House to Deposit Held Item
p.x = nx;
p.y = ny;
handleHouseDeposit();
endTurn();
return;
}
}
// 3. Check Wall / Block / Grave
const tile = state.grid[ny][nx];
if (tile === T_BLOCK) {
const bx = nx + dx, by = ny + dy;
if (p.heldItem === 'ring' && bx > 0 && by > 0 && bx < MAP_SIZE - 1 && by < MAP_SIZE - 1 && state.grid[by][bx] === T_FLOOR && !isTileOccupiedByEntity(bx, by)) {
state.grid[ny][nx] = T_FLOOR;
state.grid[by][bx] = T_BLOCK;
p.x = nx;
p.y = ny;
sfx.push();
log('You push the stone block with the Power Ring.');
endTurn();
} else {
log('A heavy block blocks your path (Requires Power Ring).');
}
return;
}
if ((tile === T_WALL || tile === T_GRAVE) && p.flySteps <= 0) {
return;
}
// 4. Move onto tile
p.x = nx;
p.y = ny;
if (p.flySteps > 0) {
p.flySteps--;
if (p.flySteps === 0) log('Fly spell wore off.');
}
sfx.step();
// 5. Check Item Pickup / Swap (1-item inventory rule)
const itemIdx = state.itemsOnMap.findIndex(i => i.x === nx && i.y === ny);
if (itemIdx !== -1) {
const groundItem = state.itemsOnMap[itemIdx];
const previousHeld = p.heldItem;
p.heldItem = groundItem.type;
state.itemsOnMap.splice(itemIdx, 1);
if (previousHeld) {
state.itemsOnMap.push({ type: previousHeld, x: nx, y: ny });
log(Swapped ${ITEMS[previousHeld].name} for ${ITEMS[groundItem.type].name}.);
} else {
log(Picked up ${ITEMS[groundItem.type].name}!);
}
sfx.pickup();
}
endTurn();
}
function handleHouseDeposit() {
const p = state.player;
if (!p.heldItem) {
p.hp = Math.min(p.maxHp, p.hp + 15);
log('Rested at your House (+15 HP).');
return;
}
const item = p.heldItem;
if (item === 'gold') {
p.maxHp += 25;
p.hp = p.maxHp;
p.heldItem = null;
sfx.deposit();
log('Deposited Gold Chest! Max HP +25 & fully healed!');
} else if (item === 'orb') {
p.str += 5;
p.heldItem = null;
sfx.deposit();
log('Deposited Power Orb! Base STR permanently +5!');
} else if (item === 'crown') {
p.crownsReturned++;
p.heldItem = null;
sfx.deposit();
log(Royal Crown secured at House! (${p.crownsReturned}/4));
if (p.crownsReturned >= 4) {
triggerEnd(true);
}
} else {
log(Resting at House with ${ITEMS[item].name}.);
}
}
function endTurn() {
revealFog();
updateEnemies();
checkGraves();
if (state.player.hp <= 0) {
state.player.hp = 0;
triggerEnd(false);
}
updateHUD();
render();
}
function updateEnemies() {
const p = state.player;
const tier = 1 + Math.floor(state.killCount / 5);
for (const enemy of state.enemies) {
if (enemy.isBoss) {
// Dragon slowly regenerates if player isn't adjacent
const dist = Math.abs(enemy.x - p.x) + Math.abs(enemy.y - p.y);
if (dist > 1 && enemy.hp < enemy.maxHp) {
enemy.hp = Math.min(enemy.maxHp, enemy.hp + 2);
}
continue;
}
const dist = Math.abs(enemy.x - p.x) + Math.abs(enemy.y - p.y);
if (dist > 8) continue; // Only active near player
// Move toward player
let dx = Math.sign(p.x - enemy.x);
let dy = Math.sign(p.y - enemy.y);
if (Math.random() < 0.5) dy = 0; else dx = 0;
const nx = enemy.x + dx;
const ny = enemy.y + dy;
// Attack / Steal if adjacent to player
if (nx === p.x && ny === p.y) {
if (p.heldItem === 'cross') continue; // Repelled by Crucifix
if (enemy.isGhost && p.heldItem) {
const stolen = p.heldItem;
p.heldItem = null;
sfx.steal();
// Teleport ghost & drop item elsewhere
const dropX = Math.max(2, Math.min(MAP_SIZE - 3, enemy.x + (Math.random() < 0.5 ? -5 : 5)));
const dropY = Math.max(2, Math.min(MAP_SIZE - 3, enemy.y + (Math.random() < 0.5 ? -5 : 5)));
state.itemsOnMap.push({ type: stolen, x: enemy.x, y: enemy.y });
if (state.grid[dropY][dropX] === T_FLOOR) {
enemy.x = dropX;
enemy.y = dropY;
}
log(A Phantom Ghost stole your ${ITEMS[stolen].name} and vanished!);
} else {
const dmg = Math.max(1, enemy.str - Math.floor(p.str / 4));
p.hp -= dmg;
sfx.hit();
log(${enemy.name} attacks you for ${dmg} DMG!);
}
continue;
}
if (nx > 0 && ny > 0 && nx < MAP_SIZE - 1 && ny < MAP_SIZE - 1 && state.grid[ny][nx] === T_FLOOR && !isTileOccupiedByEntity(nx, ny)) {
enemy.x = nx;
enemy.y = ny;
}
}
}
function checkGraves() {
if (state.enemies.length >= 18 || Math.random() > 0.08) return;
const grave = state.graves[Math.floor(Math.random() * state.graves.length)];
if (!grave) return;
const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
for (const [dx, dy] of dirs) {
const nx = grave.x + dx, ny = grave.y + dy;
if (state.grid[ny][nx] === T_FLOOR && !isTileOccupiedByEntity(nx, ny) && (nx !== state.player.x || ny !== state.player.y)) {
const tier = 1 + Math.floor(state.killCount / 4);
state.enemies.push(createMonster(nx, ny, tier));
break;
}
}
}
// Magic System
function openMagicMenu() {
if (state.gameOver) return;
const list = document.getElementById('spell-list');
list.innerHTML = '';
SPELLS.forEach(spell => {
const unlocked = state.player.exp >= spell.exp;
const li = document.createElement('li');
li.className = 'spell-item';
li.innerHTML = <div> <strong>${spell.name}</strong> <span style="color:#8b95b5">(${spell.exp} EXP)</span><br/> <small style="color:#a6b1d4">${spell.desc}</small> </div> <button ${unlocked ? '' : 'disabled'}>${unlocked ? 'CAST' : 'LOCKED'}</button>;
if (unlocked) {
li.querySelector('button').onclick = () => castSpell(spell.id);
}
list.appendChild(li);
});
document.getElementById('magic-overlay').classList.remove('hidden');
}
function castSpell(id) {
document.getElementById('magic-overlay').classList.add('hidden');
const p = state.player;
sfx.magic();
if (id === 'map') {
renderMiniMap();
document.getElementById('map-overlay').classList.remove('hidden');
} else if (id === 'home') {
p.x = state.house.x;
p.y = state.house.y;
log('Cast HOME! Warped straight to your House.');
handleHouseDeposit();
endTurn();
} else if (id === 'jump') {
for (let i = 0; i < 100; i++) {
const rx = 2 + Math.floor(Math.random() * (MAP_SIZE - 4));
const ry = 2 + Math.floor(Math.random() * (MAP_SIZE - 4));
if (state.grid[ry][rx] === T_FLOOR && !isTileOccupiedByEntity(rx, ry)) {
p.x = rx;
p.y = ry;
log('Cast JUMP! Teleported across the dungeon.');
endTurn();
break;
}
}
} else if (id === 'break') {
const tx = p.x + p.dir.x;
const ty = p.y + p.dir.y;
if (tx > 0 && ty > 0 && tx < MAP_SIZE - 1 && ty < MAP_SIZE - 1 && (state.grid[ty][tx] === T_WALL || state.grid[ty][tx] === T_BLOCK)) {
state.grid[ty][tx] = T_FLOOR;
log('Cast BREAK! Shattered the obstacle ahead.');
endTurn();
} else {
log('Nothing breakable directly in front of you.');
}
} else if (id === 'kick') {
let bx = p.x + p.dir.x;
let by = p.y + p.dir.y;
if (state.grid[by]?.[bx] === T_BLOCK) {
state.grid[by][bx] = T_FLOOR;
while (state.grid[by + p.dir.y]?.[bx + p.dir.x] === T_FLOOR && !isTileOccupiedByEntity(bx + p.dir.x, by + p.dir.y)) {
bx += p.dir.x;
by += p.dir.y;
}
state.grid[by][bx] = T_BLOCK;
sfx.push();
log('Cast KICK! Launched the stone block across the room.');
endTurn();
} else {
log('Face a stone block to use KICK.');
}
} else if (id === 'fly') {
p.flySteps = 12;
log('Cast FLY! You can phase through walls for 12 steps.');
render();
}
}
function renderMiniMap() {
const mCanvas = document.getElementById('mapCanvas');
const mCtx = mCanvas.getContext('2d');
const scale = mCanvas.width / MAP_SIZE;
mCtx.fillStyle = '#090b10';
mCtx.fillRect(0, 0, mCanvas.width, mCanvas.height);
for (let y = 0; y < MAP_SIZE; y++) {
for (let x = 0; x < MAP_SIZE; x++) {
if (state.grid[y][x] === T_FLOOR) {
mCtx.fillStyle = state.explored[y][x] ? '#2b3556' : '#161b2e';
mCtx.fillRect(x * scale, y * scale, scale, scale);
}
}
}
// Crowns
mCtx.fillStyle = '#ffd166';
state.itemsOnMap.filter(i => i.type === 'crown').forEach(c => {
mCtx.fillRect(c.x * scale, c.y * scale, scale + 1, scale + 1);
});
// Boss
const boss = state.enemies.find(e => e.isBoss);
if (boss) {
mCtx.fillStyle = '#ef476f';
mCtx.fillRect(boss.x * scale, boss.y * scale, scale + 2, scale + 2);
}
// House & Hero
mCtx.fillStyle = '#4ea8de';
mCtx.fillRect(state.house.x * scale, state.house.y * scale, scale + 1, scale + 1);
mCtx.fillStyle = '#38d973';
mCtx.fillRect(state.player.x * scale, state.player.y * scale, scale + 1, scale + 1);
}
function triggerEnd(victory) {
state.gameOver = true;
document.getElementById('end-title').textContent = victory ? 'DRAGON SLAYER VICTORY!' : 'YOU HAVE FALLEN';
document.getElementById('end-title').style.color = victory ? '#ffd166' : '#ef476f';
document.getElementById('end-desc').textContent = victory
? You returned all 4 Royal Crowns with ${state.player.exp} EXP!
: 'The dungeon claimed another hero. Try again!';
document.getElementById('end-overlay').classList.remove('hidden');
}
function updateHUD() {
const p = state.player;
document.getElementById('stat-hp').textContent = ${p.hp} / ${p.maxHp};
const pct = Math.max(0, Math.min(100, (p.hp / p.maxHp) * 100));
const fill = document.getElementById('hp-bar-fill');
fill.style.width = ${pct}%;
fill.style.background = pct < 30 ? 'var(--hp-red)' : 'var(--hp-green)';
const bonus = p.heldItem === 'sword' ? ' (+15)' : '';
document.getElementById('stat-str').textContent = ${p.str}${bonus};
document.getElementById('stat-exp').textContent = p.exp;
document.getElementById('stat-crowns').textContent = ${p.crownsReturned} / 4;
if (p.heldItem) {
const it = ITEMS[p.heldItem];
document.getElementById('held-icon').textContent = it.icon;
document.getElementById('held-name').textContent = it.name;
document.getElementById('held-desc').textContent = it.desc;
} else {
document.getElementById('held-icon').textContent = '—';
document.getElementById('held-name').textContent = 'None';
document.getElementById('held-desc').textContent = 'Walk over an item to pick up or swap.';
}
}
// Remastered Color Canvas Renderer
function render() {
ctx.fillStyle = '#090b10';
ctx.fillRect(0, 0, canvas.width, canvas.height);
const camX = Math.max(0, Math.min(MAP_SIZE - VIEW_TILES, state.player.x - Math.floor(VIEW_TILES / 2)));
const camY = Math.max(0, Math.min(MAP_SIZE - VIEW_TILES, state.player.y - Math.floor(VIEW_TILES / 2)));
// Draw Terrain
for (let vy = 0; vy < VIEW_TILES; vy++) {
for (let vx = 0; vx < VIEW_TILES; vx++) {
const mx = camX + vx;
const my = camY + vy;
const sx = vx * TILE_SIZE;
const sy = vy * TILE_SIZE;
if (!state.explored[my][mx]) continue;
const tile = state.grid[my][mx];
if (tile === T_FLOOR) {
ctx.fillStyle = '#1b2236';
ctx.fillRect(sx, sy, TILE_SIZE, TILE_SIZE);
ctx.strokeStyle = '#222b42';
ctx.strokeRect(sx, sy, TILE_SIZE, TILE_SIZE);
} else if (tile === T_WALL) {
ctx.fillStyle = '#2d6a4f'; // Emerald/Stone remastered wall
ctx.fillRect(sx, sy, TILE_SIZE, TILE_SIZE);
ctx.fillStyle = '#40916c';
ctx.fillRect(sx + 3, sy + 3, TILE_SIZE - 6, TILE_SIZE - 6);
} else if (tile === T_BLOCK) {
ctx.fillStyle = '#5c677d';
ctx.fillRect(sx + 2, sy + 2, TILE_SIZE - 4, TILE_SIZE - 4);
ctx.strokeStyle = '#979dac';
ctx.lineWidth = 2;
ctx.strokeRect(sx + 4, sy + 4, TILE_SIZE - 8, TILE_SIZE - 8);
ctx.lineWidth = 1;
} else if (tile === T_GRAVE) {
ctx.fillStyle = '#1b2236';
ctx.fillRect(sx, sy, TILE_SIZE, TILE_SIZE);
ctx.fillStyle = '#8d99ae';
ctx.fillRect(sx + 8, sy + 6, 16, 20);
ctx.fillStyle = '#2b2d42';
ctx.fillRect(sx + 14, sy + 9, 4, 12);
ctx.fillRect(sx + 11, sy + 12, 10, 4);
}
}
}
const toScreen = (mx, my) => ({
sx: (mx - camX) * TILE_SIZE,
sy: (my - camY) * TILE_SIZE,
visible: mx >= camX && mx < camX + VIEW_TILES && my >= camY && my < camY + VIEW_TILES && state.explored[my][mx]
});
// Draw House
const hPos = toScreen(state.house.x, state.house.y);
if (hPos.visible) {
ctx.fillStyle = '#e63946'; // Roof
ctx.beginPath();
ctx.moveTo(hPos.sx + 16, hPos.sy + 3);
ctx.lineTo(hPos.sx + 29, hPos.sy + 15);
ctx.lineTo(hPos.sx + 3, hPos.sy + 15);
ctx.closePath();
ctx.fill();
ctx.fillStyle = '#f1faee'; // Walls
ctx.fillRect(hPos.sx + 6, hPos.sy + 15, 20, 14);
ctx.fillStyle = '#457b9d'; // Door
ctx.fillRect(hPos.sx + 13, hPos.sy + 20, 6, 9);
}
// Draw Items
ctx.font = '20px sans-serif';
ctx.textAlign = 'center';
ctx.textBaseline = 'middle';
for (const item of state.itemsOnMap) {
const pos = toScreen(item.x, item.y);
if (pos.visible) {
ctx.fillText(ITEMS[item.type].icon, pos.sx + 16, pos.sy + 17);
}
}
// Draw Enemies
for (const enemy of state.enemies) {
const pos = toScreen(enemy.x, enemy.y);
if (!pos.visible) continue;
if (enemy.isBoss) {
// Crimson 3-Headed Dragon
ctx.fillStyle = '#d90429';
ctx.fillRect(pos.sx + 3, pos.sy + 5, 26, 22);
ctx.fillStyle = '#ffb703';
ctx.fillRect(pos.sx + 5, pos.sy + 2, 5, 6);
ctx.fillRect(pos.sx + 13, pos.sy + 1, 6, 6);
ctx.fillRect(pos.sx + 22, pos.sy + 2, 5, 6);
} else if (enemy.isGhost) {
ctx.fillStyle = 'rgba(189, 224, 254, 0.85)';
ctx.beginPath();
ctx.arc(pos.sx + 16, pos.sy + 15, 10, 0, Math.PI * 2);
ctx.fill();
} else {
ctx.fillStyle = '#f72585';
ctx.beginPath();
ctx.arc(pos.sx + 16, pos.sy + 18, 10, Math.PI, 0);
ctx.lineTo(pos.sx + 26, pos.sy + 26);
ctx.lineTo(pos.sx + 6, pos.sy + 26);
ctx.closePath();
ctx.fill();
}
}
// Draw Hero
const pPos = toScreen(state.player.x, state.player.y);
ctx.fillStyle = state.player.flySteps > 0 ? '#7ee8fa' : '#38d973';
ctx.fillRect(pPos.sx + 7, pPos.sy + 6, 18, 20);
ctx.fillStyle = '#ffe5d9'; // Face
ctx.fillRect(pPos.sx + 10, pPos.sy + 8, 12, 8);
if (state.player.heldItem === 'sword') {
ctx.fillStyle = '#7ee8fa';
ctx.fillRect(pPos.sx + 26, pPos.sy + 6, 3, 18);
}
}
// Input Listeners
window.addEventListener('keydown', e => {
const key = e.key.toLowerCase();
if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
e.preventDefault();
}
if (key === 'escape') {
document.getElementById('magic-overlay').classList.add('hidden');
document.getElementById('map-overlay').classList.add('hidden');
return;
}
if (key === ' ' || key === 'b') {
const mag = document.getElementById('magic-overlay');
if (mag.classList.contains('hidden')) openMagicMenu();
else mag.classList.add('hidden');
return;
}
if (key === 'arrowup' || key === 'w') movePlayer(0, -1);
else if (key === 'arrowdown' || key === 's') movePlayer(0, 1);
else if (key === 'arrowleft' || key === 'a') movePlayer(-1, 0);
else if (key === 'arrowright' || key === 'd') movePlayer(1, 0);
});
// UI Buttons
document.getElementById('btn-close-magic').onclick = () => document.getElementById('magic-overlay').classList.add('hidden');
document.getElementById('btn-close-map').onclick = () => document.getElementById('map-overlay').classList.add('hidden');
document.getElementById('btn-play-again').onclick = () => {
document.getElementById('end-overlay').classList.add('hidden');
initGame();
};
document.getElementById('btn-reset').onclick = () => {
document.getElementById('end-overlay').classList.add('hidden');
initGame();
};
document.getElementById('btn-mute').onclick = e => {
muted = !muted;
e.target.textContent = Sound: ${muted ? 'OFF' : 'ON'};
};
document.getElementById('btn-save').onclick = () => {
localStorage.setItem('dragonSlayerSave', JSON.stringify(state));
log('Progress saved to browser LocalStorage.');
};
document.getElementById('btn-load').onclick = () => {
const raw = localStorage.getItem('dragonSlayerSave');
if (!raw) {
log('No saved game found.');
return;
}
state = JSON.parse(raw);
updateHUD();
render();
log('Saved game loaded!');
};
initGame();
})();
