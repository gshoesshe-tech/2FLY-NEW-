const fs=require('node:fs');
const path=require('node:path');
const {execSync}=require('node:child_process');
if(!fs.existsSync(path.join(__dirname,'android','gradlew'))) execSync('npx cap add android',{cwd:__dirname,stdio:'inherit'});
