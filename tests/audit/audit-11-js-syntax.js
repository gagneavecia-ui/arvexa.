#!/usr/bin/env node
/* AUDIT 11 — Syntaxe JS : chaque .js ET chaque bloc <script> inline de chaque page
   Technique : extraction + node --check équivalent (new Function sur code transformé).
   Une erreur de syntaxe = page entière morte. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
let bad = 0;
const ESM_STRIP = (code) => code
  .replace(/import\s*[\s\S]*?from\s*["'][^"']+["'];?/g, '')
  .replace(/import\s*["'][^"']+["'];?/g, '')
  .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')
  .replace(/\bexport\s+default\s+/g, '')
  .replace(/\bexport\s+\*[^;]*;?/g, '')
  .replace(/\bexport\s+(async\s+)?function/g, '$1function')
  .replace(/\bexport\s+(const|let|var|class)\b/g, '$1');
for (const f of fs.readdirSync(ROOT).filter(x => x.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  try { new vm.Script(src, { filename: f }); }
  catch (e) {
    try { new vm.Script(ESM_STRIP(src), { filename: f }); } /* module ES : import/export légitimes */
    catch (e2) { console.log(`❌ ${f} : ${e2.message}`); bad++; }
  }
}
for (const p of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
  let i = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const attrs = m[1] || '';
    if (/src\s*=/.test(attrs)) continue;
    /* on ne vérifie QUE les vrais scripts JS : sans type, module ou text/javascript */
    const t = (attrs.match(/type\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    if (t && !/^(module|text\/javascript|application\/javascript)$/i.test(t)) continue;
    const code = m[2];
    if (!code.trim()) continue;
    // modules ES : new Function ne supporte pas import/export → test vm avec parse seulement
    try { new vm.Script(code, { filename: `${p}#inline-${i}` }); }
    catch (e) {
      // retente en masquant les import/export ESM (y compris multi-lignes) pour ne signaler que les VRAIES erreurs
      const patched = code
        .replace(/import\s*[\s\S]*?from\s*["'][^"']+["'];?/g, '')
        .replace(/import\s*["'][^"']+["'];?/g, '')
        .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')
        .replace(/\bexport\s+default\s+/g, '')
        .replace(/\bexport\s+\*[^;]*;?/g, '')
        .replace(/\bexport\s+(async\s+)?function/g, '$1function')
        .replace(/\bexport\s+(const|let|var|class)\b/g, '$1');
      try { new vm.Script(patched, { filename: `${p}#inline-${i}` }); }
      catch (e2) {
        try { new (Object.getPrototypeOf(async function () {}).constructor)(patched); } /* module : top-level await légitime */
        catch (e3) { console.log(`❌ ${p} bloc inline #${i} : ${e3.message}`); bad++; }
      }
    }
    i++;
  }
}
console.log(bad ? `AUDIT 11 : ${bad} erreur(s) de syntaxe` : '✅ AUDIT 11 : syntaxe JS valide partout (fichiers + blocs inline)');
process.exit(bad ? 1 : 0);
