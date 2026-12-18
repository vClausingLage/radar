// Run from the dev console on a fresh game. This replaces the active scene.
// await (await import('/tools/campaignChecks.js')).checkCampaign()
// Exercise the actual mission triggers without waiting through whole sorties.
export async function checkCampaign() {
    const { game, stepGame } = window;
    const awake = game.loop.running;
    game.loop.sleep();
    const results = [];
    const layouts = new Map();

    async function stopScenes() {
        for (const scene of game.scene.getScenes(true)) game.scene.stop(scene.scene.key);
        await stepGame(2);
    }

    async function launch(key, difficulty) {
        await stopScenes();
        game.scene.start(key, { difficulty, layoutSeed: 55 });
        const scene = game.scene.getScene(key);
        for (let i = 0; i < 600 && (!game.scene.isActive(key) || !scene.player?.active); i++) {
            await new Promise(resolve => setTimeout(resolve, 12));
            await stepGame(1);
        }
        if (!scene.player?.active) throw Error(key + ' failed to load');
        const positions = JSON.stringify(scene.pickets.map(p => [p.x, p.y, p.angle]));
        if (layouts.has(key) && positions !== layouts.get(key)) throw Error(key + ' picket layout changed');
        layouts.set(key, positions);
        return scene;
    }

    try {
        for (const [difficulty, speed, delay, lead, deadline, stagger] of [
            ['rookie', .13, 45, 680, 110, 85],
            ['regular', .15, 30, 600, 100, 55],
            ['veteran', .165, 20, 550, 90, 22],
        ]) {
            function check(ok, label) {
                if (!ok) throw Error(difficulty + ' ' + label);
            }
            const train = await launch('Level1', difficulty);
            check(!train.friendlies.length && train.pickets.length === 4, 'cold start');
            train.airborneAt = train.time.now;
            train.onAirborne();
            check(train.friendlies.length === 3 && train.friendlies.every(s => s.getSpeed() === speed), 'traffic');
            await stepGame(60);
            check(train.friendlies[0].y > 1050 && !train.outcome, 'traffic moving');

            const tow = await launch('Level2', difficulty);
            tow.airborneAt = tow.time.now;
            tow.onAirborne();
            tow.player.setPosition(tow.lantern.x + 100, tow.lantern.y);
            tow.player.setCurrentSpeed(0);
            tow.onFriendlyIdentified();
            tow.updateMission(tow.player, 4999);
            check(!tow.towLine && !tow.raider, 'premature hookup');
            tow.updateMission(tow.player, 1);
            check(tow.towLine?.isAttached(), 'hookup');
            tow.time.now += delay * 1000 - 1;
            tow.updateMission(tow.player, 0);
            check(!tow.raider, 'early raider');
            tow.time.now++;
            tow.updateMission(tow.player, 0);
            check(tow.raider?.active && tow.pickets.length === 2, 'tow raider');

            for (const stalled of [false, true]) {
                const raid = await launch('Level3', difficulty);
                raid.airborneAt = raid.time.now;
                raid.onAirborne();
                raid.time.now += 20000;
                raid.updateMission();
                check(raid.mule?.active && !raid.raiders.length && !raid.raidSeen.size, 'Mule entry');
                const { x, y } = raid.mule;
                if (stalled) raid.time.now += deadline * 1000 - 1;
                else raid.mule.setPosition(x + lead - 1, y);
                raid.updateMission();
                check(!raid.raiders.length, 'early lead');
                if (stalled) raid.time.now++;
                else raid.mule.setPosition(x + lead + 1, y);
                raid.updateMission();
                check(raid.raiders.length === 1, 'lead launch');
                raid.time.now += stagger * 1000 - 1;
                raid.updateMission();
                check(raid.raiders.length === 1, 'early reinforcement');
                raid.time.now++;
                raid.updateMission();
                raid.updateMission();
                check(raid.raiders.length === 2 && !raid.outcome, 'reinforcement count');

                const [first, second] = raid.raiders;
                check(first.radar.getWeaponLoad('VIM-177') > 0
                    && (first.radar.getWeaponLoad('VIM-220') === 0) === (difficulty === 'regular')
                    && second.radar.getWeaponLoad('VIM-220') > 0, 'raider loadouts');

                // Stop both raiders before the hauler gets home. Loss reporting
                // must work after Matter has already dropped each ship's body.
                for (const ship of raid.raiders) {
                    const last = ship.getPosition();
                    ship.destroy();
                    check(ship.destroyedPosition?.x === last.x && ship.destroyedPosition?.y === last.y, 'splash position');
                }
                raid.updateLosses();
                check(!raid.outcome && raid.splashed.size === 2, 'wait for Mule');
                raid.mule.setPosition(1900, 3250);
                raid.landArrivedTraffic();
                check(!raid.outcome, 'outside landing approach');
                raid.mule.setPosition(1940, 3440);
                // Keep synthetic victories out of saved scores and campaign unlocks.
                const show = raid.showOutcome;
                try {
                    raid.showOutcome = () => {};
                    raid.landArrivedTraffic();
                } finally {
                    raid.showOutcome = show;
                }
                check(raid.outcome === 'complete', 'capture before border avoidance');
            }
            results.push({ difficulty, speed, delay, lead, deadline, stagger });
        }
        return results;
    } finally {
        await stopScenes();
        game.scene.start('StartMenu');
        if (awake) game.loop.wake();
    }
}
