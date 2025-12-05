const { app, BrowserWindow, ipcMain, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const child_process = require('child_process');
const os = require('os');

app.disableHardwareAcceleration();

let mainWindow;
const CACHE_PATH = path.join(app.getPath('userData'), 'steam_names_v3.json');
let steamNameCache = new Map();

// Cargar caché
try {
    if (fs.existsSync(CACHE_PATH)) {
        steamNameCache = new Map(JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8')));
    }
} catch (e) { }

function saveCache() {
    try {
        fs.writeFileSync(CACHE_PATH, JSON.stringify(Array.from(steamNameCache.entries())));
    } catch (e) { }
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1280, height: 850, minWidth: 900, minHeight: 600,
        title: 'Crisol Launcher',
        frame: false,
        backgroundColor: '#0f0f13',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            webSecurity: false,
            backgroundThrottling: false
        }
    });
    mainWindow.loadFile('index.html');
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
    saveCache();
    if (process.platform !== 'darwin') app.quit();
});

ipcMain.on('window-minimize', () => mainWindow.minimize());
ipcMain.on('window-maximize', () => mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize());
ipcMain.on('window-close', () => mainWindow.close());

// CONTROLADORES
ipcMain.on('open-folder', (event, gamePath) => {
    if (!gamePath) return;
    try {
        if (fs.existsSync(gamePath)) shell.showItemInFolder(gamePath);
    } catch (e) { }
});

ipcMain.on('uninstall-game', (event, game) => {
    if (game.platform === 'Steam') {
        shell.openExternal(`steam://uninstall/${game.appId}`);
    } else if (game.platform === 'GOG') {
        const folder = path.dirname(game.path);
        const uninstaller = findFile(folder, 'unins000.exe');
        if (uninstaller) shell.openPath(uninstaller);
        else shell.openExternal('ms-settings:appsfeatures');
    } else {
        shell.openExternal('ms-settings:appsfeatures');
    }
});

// RUTAS 
// aqui agregamos rutas aextr si sabemos que existen otras posibles rutas de juegos
const STEAM_ROOT = 'C:\\Program Files (x86)\\Steam';
const STEAM_USERDATA = path.join(STEAM_ROOT, 'userdata');
const DEFAULT_STEAM_APPS = path.join(STEAM_ROOT, 'steamapps');
const STEAM_IMAGE_CACHE = path.join(STEAM_ROOT, 'appcache', 'librarycache');

// RUTAS GOG DB
const GOG_DB_PATH = 'C:\\ProgramData\\GOG.com\\Galaxy\\storage\\galaxy-2.0.db';

// RUTAS EPIC GAMES (MANIFESTS)
const EPIC_MANIFEST_PATH = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');

const OTHER_PATHS = [
    //AQUI EXACTAMENTE AGREGAMOS LAS RUTAS CON comillas
    'C:\\GOG Games',
    'C:\\Program Files (x86)\\GOG Galaxy\\Games',
    'D:\\GOG Games', 'E:\\GOG Games',
    'C:\\Riot Games',
    'C:\\Program Files\\Epic Games',
    'C:\\Program Files (x86)\\Epic Games',
    'D:\\Epic Games',
    'C:\\Games', 'D:\\Games', 'E:\\Games'
];

const BLOCKED_IDS = ['228980', '228990', '1002', '1003', '1004', '1005', '1826330', '1493710', '1070560', '1391110'];
const JUNK_KEYWORDS = ['server', 'tool', 'sdk', 'redist', 'config', 'install', 'soundtrack', 'driver', 'artwork', 'common', 'shared', 'directx'];
const EXE_OVERRIDES = {
    //excepciones en ciertos juegos 
    'half-life': 'hl.exe', 'counter-strike': 'hl.exe', 'portal': 'hl2.exe',
    'left 4 dead 2': 'left4dead2.exe', 'fallout new vegas': 'falloutnv.exe',
    'gta vice city': 'gta-vc.exe', 'league of legends': 'LeagueClient.exe'
};

// --- MÓDULO SOCIAL: SCANNER DE AMIGOS (STEAM) ---
ipcMain.handle('scan-friends', async () => {
    const friendIds = new Set();

    // Buscar en localconfig.vdf de Steam
    if (fs.existsSync(STEAM_USERDATA)) {
        try {
            const users = fs.readdirSync(STEAM_USERDATA);
            for (const u of users) {
                const localCfg = path.join(STEAM_USERDATA, u, 'config', 'localconfig.vdf');
                if (fs.existsSync(localCfg)) {
                    const content = fs.readFileSync(localCfg, 'utf8');

                    // Buscar bloque "Friends"
                    const friendsStart = content.indexOf('"Friends"');
                    if (friendsStart !== -1) {
                        // Extraer un bloque razonable para buscar IDs
                        const chunk = content.substring(friendsStart, friendsStart + 100000);
                        // Regex para IDs de Steam (17 dígitos)
                        // Formato típico: "76561198000000000" { ... }
                        const regex = /"(\d{17})"\s*\{/g;
                        let match;
                        while ((match = regex.exec(chunk)) !== null) {
                            friendIds.add(match[1]);
                        }
                    }
                }
            }
        } catch (e) { console.error("Error scan friends:", e); }
    }

    // Retornamos array de IDs únicos
    return Array.from(friendIds);
});

// Obtener perfil público de Steam (Sin API Key, usando XML legacy)
ipcMain.handle('fetch-friend-profile', async (e, steamId) => {
    return new Promise((resolve) => {
        const req = net.request(`https://steamcommunity.com/profiles/${steamId}?xml=1`);
        req.on('response', (res) => {
            let data = '';
            res.on('data', (chunk) => data += chunk);
            res.on('end', () => {
                try {
                    // Parser XML super básico (regex) para evitar dependencias
                    const nameMatch = data.match(/<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/) || data.match(/<steamID>(.*?)<\/steamID>/);
                    const avatarMatch = data.match(/<avatarMedium><!\[CDATA\[(.*?)\]\]><\/avatarMedium>/) || data.match(/<avatarMedium>(.*?)<\/avatarMedium>/);
                    const stateMatch = data.match(/<onlineState>(.*?)<\/onlineState>/);
                    const gameMatch = data.match(/<stateMessage><!\[CDATA\[(.*?)\]\]><\/stateMessage>/) || data.match(/<stateMessage>(.*?)<\/stateMessage>/);

                    resolve({
                        id: steamId,
                        name: nameMatch ? nameMatch[1] : `User ${steamId.substring(0, 5)}...`,
                        avatar: avatarMatch ? avatarMatch[1] : null,
                        status: stateMatch ? stateMatch[1] : 'offline', // online, offline, in-game
                        game: gameMatch ? gameMatch[1] : '',
                        platform: 'Steam'
                    });
                } catch (e) { resolve(null); }
            });
        });
        req.on('error', () => resolve(null));
        req.end();
    });
});

// --- PARSER STEAM STATS (JUEGOS) ---
function extractSteamAppsData(fileContent) {
    const data = new Map();
    const start = fileContent.indexOf('"apps"');
    if (start === -1) return data;
    const open = fileContent.indexOf('{', start);
    if (open === -1) return data;

    let level = 1;
    let end = open + 1;
    for (; end < fileContent.length; end++) {
        if (fileContent[end] === '{') level++;
        else if (fileContent[end] === '}') level--;
        if (level === 0) break;
    }
    const block = fileContent.substring(open + 1, end);
    const lines = block.split('\n');
    let currentId = null;

    for (const line of lines) {
        const trimmed = line.trim();
        const idMatch = trimmed.match(/^"(\d{3,10})"/);
        if (idMatch) {
            currentId = idMatch[1];
            if (!data.has(currentId)) {
                data.set(currentId, { playTime: 0, lastPlayed: 0 });
            }
            continue;
        }
        if (currentId) {
            const ptMatch = trimmed.match(/"PlayTime"\s+"(\d+)"/i);
            if (ptMatch) data.get(currentId).playTime = parseInt(ptMatch[1]);
            const lpMatch = trimmed.match(/"LastPlayed"\s+"(\d+)"/i);
            if (lpMatch) data.get(currentId).lastPlayed = parseInt(lpMatch[1]);
        }
    }
    return data;
}

// --- SCANNER GOG DB ---
function scanGogGalaxyDB(uniqueMap, idCounter) {
    if (!fs.existsSync(GOG_DB_PATH)) return idCounter;
    try {
        const tempDb = path.join(os.tmpdir(), 'crisol_gog_dump.db');
        fs.copyFileSync(GOG_DB_PATH, tempDb);
        const buffer = fs.readFileSync(tempDb);
        const content = buffer.toString('latin1');

        const regex = /"releaseKey":"(gog_\d+)"[\s\S]*?"title":"([^"]+)"/g;
        let match;
        while ((match = regex.exec(content)) !== null) {
            const key = match[1];
            let title = match[2];
            try { title = JSON.parse(`"${title}"`); } catch (e) { }

            if (!uniqueMap.has(key)) {
                uniqueMap.set(key, {
                    id: idCounter++,
                    title: title,
                    platform: 'GOG',
                    path: null,
                    installed: false,
                    image: null,
                    appId: key.replace('gog_', ''),
                    playTime: 0, lastPlayed: 0
                });
            }
        }
        try { fs.unlinkSync(tempDb); } catch (e) { }
    } catch (e) { }
    return idCounter;
}

// --- SCANNER EPIC GAMES (MANIFESTOS) ---
function scanEpicGamesManifests(uniqueMap, idCounter) {
    if (!fs.existsSync(EPIC_MANIFEST_PATH)) return idCounter;

    try {
        const files = fs.readdirSync(EPIC_MANIFEST_PATH);
        for (const file of files) {
            if (file.endsWith('.item')) {
                try {
                    const content = fs.readFileSync(path.join(EPIC_MANIFEST_PATH, file), 'utf8');
                    const data = JSON.parse(content);

                    if (data.DisplayName && data.InstallLocation) {
                        const key = `epic-${data.AppName || data.CatalogItemId}`;

                        if (!uniqueMap.has(key)) {
                            let exePath = path.join(data.InstallLocation, data.LaunchExecutable || '');
                            if (!fs.existsSync(exePath)) {
                                exePath = findExe(data.InstallLocation, data.DisplayName);
                            }

                            uniqueMap.set(key, {
                                id: idCounter++,
                                title: data.DisplayName,
                                platform: 'Epic',
                                path: exePath || data.InstallLocation,
                                installed: true,
                                image: null,
                                appId: key,
                                playTime: 0,
                                lastPlayed: 0
                            });
                        }
                    }
                } catch (err) { }
            }
        }
    } catch (e) { }
    return idCounter;
}

// --- API STEAM ---
ipcMain.handle('fetch-steam-name', async (event, appId) => {
    if (steamNameCache.has(appId)) return steamNameCache.get(appId);
    return new Promise((resolve) => {
        const request = net.request(`https://store.steampowered.com/api/appdetails?appids=${appId}&filters=basic`);
        request.on('response', (response) => {
            let data = '';
            response.on('data', (chunk) => data += chunk);
            response.on('end', () => {
                try {
                    const json = JSON.parse(data);
                    if (json[appId] && json[appId].success) {
                        const name = json[appId].data.name;
                        steamNameCache.set(appId, name);
                        saveCache();
                        resolve(name);
                    } else {
                        steamNameCache.set(appId, `App ${appId}`);
                        resolve(`App ${appId}`);
                    }
                } catch (e) { resolve(`App ${appId}`); }
            });
        });
        request.on('error', () => resolve(`App ${appId}`));
        request.end();
    });
});

// --- ESCÁNER MAESTRO ---
ipcMain.handle('scan-games-real', async () => {
    const uniqueMap = new Map();
    let idCounter = 1;
    const log = (msg) => { try { mainWindow.webContents.send('scan-log', msg); } catch (e) { } };

    log("Escaneando Steam...");

    // 1. STEAM INSTALADOS
    let steamLibs = [DEFAULT_STEAM_APPS];
    try {
        if (fs.existsSync(path.join(DEFAULT_STEAM_APPS, 'libraryfolders.vdf'))) {
            const txt = fs.readFileSync(path.join(DEFAULT_STEAM_APPS, 'libraryfolders.vdf'), 'utf8');
            const matches = txt.matchAll(/"path"\s+"(.+?)"/g);
            for (const m of matches) steamLibs.push(path.join(m[1].replace(/\\\\/g, '\\'), 'steamapps'));
        }
    } catch (e) { }
    steamLibs = [...new Set(steamLibs)];

    for (const lib of steamLibs) {
        if (!fs.existsSync(lib)) continue;
        try {
            const files = fs.readdirSync(lib).filter(f => f.endsWith('.acf'));
            for (const file of files) {
                const data = readAcf(path.join(lib, file));
                if (data && !BLOCKED_IDS.includes(data.AppID)) {
                    const folder = path.join(lib, 'common', data.InstallDir);
                    let exe = findExe(folder, data.Name);
                    if (!exe && fs.existsSync(path.join(folder, 'hl2.exe'))) exe = path.join(folder, 'hl2.exe');
                    if (!steamNameCache.has(String(data.AppID))) steamNameCache.set(String(data.AppID), data.Name);

                    uniqueMap.set(String(data.AppID), {
                        id: idCounter++,
                        title: data.Name,
                        platform: 'Steam',
                        path: exe || folder,
                        installed: true,
                        image: getSteamImage(data.AppID),
                        appId: String(data.AppID),
                        playTime: 0,
                        lastPlayed: 0
                    });
                }
            }
        } catch (e) { }
    }

    log("Escaneando Epic Games...");
    // 2. EPIC GAMES
    idCounter = scanEpicGamesManifests(uniqueMap, idCounter);

    log("Escaneando GOG y Otros...");

    // 3. ESCÁNER INSTALADOS (GOG + OTROS)
    for (const basePath of OTHER_PATHS) {
        if (!fs.existsSync(basePath)) continue;
        try {
            const dirs = fs.readdirSync(basePath, { withFileTypes: true });
            for (const d of dirs) {
                if (d.isDirectory() && !d.name.startsWith('.') && !isJunk(d.name)) {
                    const fullPath = path.join(basePath, d.name);

                    // A. DETECCIÓN GOG
                    const gogData = checkGogGame(fullPath);
                    if (gogData) {
                        const key = `gog-${gogData.id}`;
                        if (!uniqueMap.has(key)) {
                            uniqueMap.set(key, {
                                id: idCounter++,
                                title: gogData.name,
                                platform: 'GOG',
                                path: gogData.exe || fullPath,
                                installed: true,
                                image: null,
                                appId: gogData.id,
                                playTime: 0, lastPlayed: 0
                            });
                        }
                        continue;
                    }

                    // B. DETECCIÓN GENÉRICA
                    const key = `local-${d.name.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
                    if (uniqueMap.has(key)) continue;

                    const exe = findExe(fullPath, d.name);
                    if (exe) {
                        let plat = 'PC';
                        if (basePath.toLowerCase().includes('riot')) plat = 'Riot';
                        if (basePath.toLowerCase().includes('epic')) plat = 'Epic';

                        uniqueMap.set(key, {
                            id: idCounter++,
                            title: d.name,
                            platform: plat,
                            path: exe,
                            installed: true,
                            image: null,
                            appId: key,
                            playTime: 0, lastPlayed: 0
                        });
                    }
                }
            }
        } catch (e) { }
    }

    // 4. LIBRERÍA GOG COMPLETA
    log("Leyendo DB de GOG Galaxy...");
    idCounter = scanGogGalaxyDB(uniqueMap, idCounter);

    log("Leyendo biblioteca Steam...");

    // 5. STEAM NO INSTALADOS
    if (fs.existsSync(STEAM_USERDATA)) {
        try {
            const users = fs.readdirSync(STEAM_USERDATA);
            for (const u of users) {
                const sharedCfg = path.join(STEAM_USERDATA, u, '7', 'remote', 'sharedconfig.vdf');
                if (fs.existsSync(sharedCfg)) {
                    const txt = fs.readFileSync(sharedCfg, 'utf8');
                    const matches = txt.match(/"(\d{3,10})"\s*\{/g);
                    if (matches) {
                        matches.forEach(m => {
                            const aid = m.match(/\d+/)[0];
                            addSteamAppToMap(aid, uniqueMap, idCounter++);
                        });
                    }
                }

                const localCfg = path.join(STEAM_USERDATA, u, 'config', 'localconfig.vdf');
                if (fs.existsSync(localCfg)) {
                    const txt = fs.readFileSync(localCfg, 'utf8');
                    const statsMap = extractSteamAppsData(txt);
                    statsMap.forEach((stats, aid) => {
                        if (uniqueMap.has(aid)) {
                            const existing = uniqueMap.get(aid);
                            existing.playTime = stats.playTime;
                            existing.lastPlayed = stats.lastPlayed;
                        } else {
                            addSteamAppToMap(aid, uniqueMap, idCounter++, stats);
                        }
                    });
                }
            }
        } catch (e) { }
    }

    // 6. CACHÉ VISUAL STEAM
    if (fs.existsSync(STEAM_IMAGE_CACHE)) {
        try {
            const cacheFiles = fs.readdirSync(STEAM_IMAGE_CACHE);
            for (const file of cacheFiles) {
                const match = file.match(/^(\d+)_(library_600x900|header)\.jpg$/);
                if (match) {
                    const aid = match[1];
                    addSteamAppToMap(aid, uniqueMap, idCounter++);
                }
            }
        } catch (e) { }
    }

    return Array.from(uniqueMap.values());
});

// --- HELPER GOG INSTALADOS ---
function checkGogGame(folderPath) {
    try {
        const files = fs.readdirSync(folderPath);
        const infoFile = files.find(f => f.startsWith('goggame-') && (f.endsWith('.info') || f.endsWith('.json')));
        if (infoFile) {
            const content = fs.readFileSync(path.join(folderPath, infoFile), 'utf8');
            const data = JSON.parse(content);
            let exePath = null;
            if (data.playTasks) {
                const primaryTask = data.playTasks.find(t => t.isPrimary);
                if (primaryTask && primaryTask.path) {
                    exePath = path.join(folderPath, primaryTask.path);
                }
            }
            if (!exePath) exePath = findExe(folderPath, data.name || "game");
            return {
                id: data.gameId || data.clientId,
                name: data.name,
                exe: exePath
            };
        }
    } catch (e) { }
    return null;
}

function addSteamAppToMap(aid, map, id, stats = { playTime: 0, lastPlayed: 0 }) {
    if (map.has(aid) || BLOCKED_IDS.includes(aid)) return;
    let title = `App ${aid}`;
    let needsFetch = true;
    if (steamNameCache.has(aid)) {
        title = steamNameCache.get(aid);
        needsFetch = false;
        if (isJunk(title)) return;
    }
    map.set(aid, {
        id: id,
        title: title,
        platform: 'Steam',
        path: `steam://install/${aid}`,
        installed: false,
        image: getSteamImage(aid),
        appId: aid,
        needsNameFetch: needsFetch,
        playTime: stats.playTime,
        lastPlayed: stats.lastPlayed
    });
}

function isJunk(name) { return JUNK_KEYWORDS.some(k => name.toLowerCase().includes(k)); }

function readAcf(p) {
    try {
        const c = fs.readFileSync(p, 'utf8');
        const id = c.match(/"appid"\s+"(\d+)"/i);
        const nm = c.match(/"name"\s+"(.+?)"/i);
        const dr = c.match(/"installdir"\s+"(.+?)"/i);
        if (id && nm) return { AppID: id[1], Name: nm[1], InstallDir: dr ? dr[1] : '' };
    } catch (e) { } return null;
}

function getSteamImage(id) {
    const local = path.join(STEAM_IMAGE_CACHE, `${id}_library_600x900.jpg`);
    if (fs.existsSync(local)) return `file:///${local.replace(/\\/g, '/')}`;
    return `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/library_600x900.jpg`;
}

function findExe(folder, name) {
    if (!fs.existsSync(folder)) return null;
    const lowerName = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [k, v] of Object.entries(EXE_OVERRIDES)) {
        if (lowerName.includes(k.replace(/[^a-z0-9]/g, ''))) {
            const t = path.join(folder, v); if (fs.existsSync(t)) return t;
        }
    }
    try {
        const files = fs.readdirSync(folder);
        const exes = files.filter(f => f.toLowerCase().endsWith('.exe') && !['uninstall', 'unitycrash'].some(b => f.includes(b)));
        if (exes.length === 0) return null;
        const exact = exes.find(f => f.toLowerCase().replace(/[^a-z0-9]/g, '').includes(lowerName));
        if (exact) return path.join(folder, exact);
        const heaviest = exes.reduce((prev, current) => {
            const sPrev = fs.statSync(path.join(folder, prev)).size;
            const sCurr = fs.statSync(path.join(folder, current)).size;
            return (sPrev > sCurr) ? prev : current;
        });
        return path.join(folder, heaviest);
    } catch { } return null;
}

function findFile(folder, filename) {
    try {
        if (!fs.existsSync(folder)) return null;
        const files = fs.readdirSync(folder);
        const match = files.find(f => f.toLowerCase() === filename.toLowerCase());
        return match ? path.join(folder, match) : null;
    } catch { return null; }
}

ipcMain.on('launch-game-real', (e, p) => {
    try {
        if (p.startsWith('steam://')) shell.openExternal(p);
        else child_process.spawn(p, [], { cwd: path.dirname(p), detached: true, stdio: 'ignore' }).unref();
    } catch (err) { }
});