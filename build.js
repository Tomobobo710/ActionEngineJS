const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

// The list of files, and their order, is index.html's: a new engine file goes in there and the build has it too.
const SOUNDFONT = 'actionengine/sound/soundfont/timgm6mb/';

function engineFiles() {
    const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    const files = [...page.matchAll(/<script\s[^>]*src="(actionengine\/[^"]+)"/g)].map((match) => match[1]);

    // The page fetches the soundfont in pieces when a song needs it. The bundle has nowhere to fetch from: the pieces go in.
    const at = files.indexOf(SOUNDFONT + 'SF2Index.js');
    if (at < 0) throw new Error('index.html no longer lists the soundfont: build.js puts its pieces in there');
    const chunks = fs.readdirSync(path.join(__dirname, SOUNDFONT, 'chunks')).filter((name) => name.endsWith('.js')).sort();
    files.splice(at, 1, ...chunks.map((name) => SOUNDFONT + 'chunks/' + name), SOUNDFONT + 'SF2IndexInline.js');

    return files;
}

async function bundle() {
    // Read all files in order
    let content = '';
    for (const file of engineFiles()) {
        console.log(`Adding ${file}...`);
        content += fs.readFileSync(path.join(__dirname, file), 'utf8') + '\n';
    }

    // Ensure dist directory exists
    if (!fs.existsSync('dist')) {
        fs.mkdirSync('dist');
    }
    
    // Write concatenated file
    const tempFile = 'dist/action-engine-temp.js';
    fs.writeFileSync(tempFile, content);
    
    try {
         // Minify with esbuild
         await esbuild.build({
             entryPoints: [tempFile],
             outfile: 'dist/action-engine.min.js',
             minify: true,
             bundle: false // Don't bundle, we already concatenated
         });
        
        console.log('✓ Built: dist/action-engine.min.js');
        
        // Clean up temp file
        fs.unlinkSync(tempFile);
    } catch (error) {
        console.error('Build failed:', error);
        process.exit(1);
    }
}

bundle();
