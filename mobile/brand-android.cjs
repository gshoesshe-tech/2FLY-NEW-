const fs=require('node:fs');
const path=require('node:path');
const app=path.join(__dirname,'android','app');
const main=path.join(app,'src','main');
function change(file,fn){const before=fs.readFileSync(file,'utf8'); const after=fn(before); fs.writeFileSync(file,after);}
const drawable=path.join(main,'res','drawable');fs.mkdirSync(drawable,{recursive:true});
// Internal monochrome 2FLY wordmark; the native launcher uses the same vector.
fs.writeFileSync(path.join(drawable,'staff_icon.xml'),`<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
  <path android:fillColor="#101014" android:pathData="M0,0H108V108H0Z"/>
  <path android:strokeColor="#FFFFFF" android:strokeWidth="3.8" android:strokeLineCap="square" android:strokeLineJoin="round" android:fillColor="#00000000" android:pathData="M26,44L29,38H38L36,47L24,57L23,62H36 M44,62L49,38H61 M47,49H57 M66,38L61,62H73 M79,38L83,49L92,38 M83,49L80,62"/>
  <path android:strokeColor="#FFFFFF" android:strokeWidth="1.4" android:fillColor="#00000000" android:pathData="M34,75H40L39,78H34V81H39 M45,75H52 M48.5,75V81 M56,81V75H62V81 M56,78H62 M67,81V75H73 M67,78H72 M78,81V75H84 M78,78H83"/>
</vector>`);
change(path.join(main,'AndroidManifest.xml'),s=>s.replace(/android:icon="[^"]+"/,'android:icon="@drawable/staff_icon"').replace(/android:roundIcon="[^"]+"/,'android:roundIcon="@drawable/staff_icon"').replace('android:allowBackup="true"','android:allowBackup="false"'));
change(path.join(main,'res','values','styles.xml'),s=>{
  const target='<item name="android:background">@drawable/splash</item>';
  const branded='<item name="windowSplashScreenBackground">#101014</item>\n        <item name="windowSplashScreenAnimatedIcon">@drawable/staff_icon</item>\n        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>';
  if(s.includes(branded)) return s;
  if(!s.includes(target)) throw Error('Unexpected splash template');
  return s.replace(target,branded);
});
change(path.join(app,'build.gradle'),s=>{
 if(!/versionCode\s+\d+/.test(s)||!/versionName\s+"[^"]+"/.test(s)) throw Error('Missing Android version');
 return s.replace(/versionCode\s+\d+/,'versionCode 2').replace(/versionName\s+"[^"]+"/,'versionName "2.0.0"');
});
console.log('Applied 2FLY STAFF V2 native icon, splash and version.');
