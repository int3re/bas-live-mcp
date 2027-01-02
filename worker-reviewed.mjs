// Normalized BAS 31.3.4 module signatures reviewed with REA.
// No runtime-generated template or user-supplied path is evaluated.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const approved={
  "IdleEmulation": {
    "manifest": "JIU-_xz9a7Z8pHejPJ0ObuEqBEhE79ebh7rNMzDci_g",
    "engine": "ixuOX0iR2Gadw6uyBiuUrFoLF525gEfgOJKNHw-aBXE",
    "codes": {
      "IdleEmulationResetGeneralSettings": "-DrU4spdCMC0h1If6JH75Z_N5OmvDpjlQTOhueRBLDM",
      "IdleEmulationSetDebug": "_haxOZia9F0CM0RhxDV1tCZbne8Y4EYwgXuJm9qrZ08"
    }
  },
  "Clipboard": {
    "manifest": "8YCDzgRa7-G1EHPezB0LELNYVtoc0BFkzpEfjvTcyL8",
    "engine": "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
    "codes": {
      "clipboard_getclipboard": "xxirxQKdAssgK7Z66-mgbQXFbcvrgTUo_dJ24dutfso",
      "clipboard_setclipboard": "1LldRnWA7-dTTLgbM7mOQ7FuFZMNah3wgC-X8XZUvzw"
    }
  },
  "FunctionAsyncCall": {
    "manifest": "TFLjjGV78JTyCCoFSae9q4hfSOZgfpEMLae4DRU3TSM",
    "engine": "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
    "codes": {
      "asyncfunction_call": "bO7X9pqRFMM5KUhVZID-Jk92yQJaraNeIrk-Xaxw5KM",
      "asyncfunction_stop": "Bnc5v_7-G7DRTrQBrHDQES0kQ_iK_Y8N7iSgLZhKO4w"
    }
  },
  "AI": {
    "manifest": "amGjlPwcOVEonVRn3MPqcbd4Qc0TELk7UN1QLo84v88",
    "engine": "b_3dwHmzJnnizrqRPwb8SpYfjVfF4G43B8PoytDkPMU",
    "codes": {
      "AiConfig": "UThnhSvDJl-VTkGF07g2IHXA_kzjkABWAAoM3gFwPpI",
      "AiChat": "u4PgyEG46QimPK3lypwnNHZrw66_SiThp6cDhdCx5mY"
    }
  },
  "MailDeprecated": {
    "manifest": "_3Vb1RspUpSG9UYk_KtlHnei2fOYbllYI_9qJLz-C-Q",
    "engine": "d0ZcxznKCC3b4Pwo3ibrq3FpFl28QopehtRhgfnWems",
    "codes": {
      "emailsettings": "EnPrip4JWqka0MsA7SFRloK_V2yuoah5pohWYlXgG4o",
      "emaillength": "cy_buBZQtkRW8adqTaUI4k_LMok07E2Vc0SD7OlAoHc",
      "emailsearchfirst": "_la2seu8-923JEWKsY45S38HHdUuHJhb8Wh4dMoSlYs",
      "emailsearchall": "esC63_Gzjh7NA7lJTXeRJ_OJxdIl2akC_nBV0nneDMc",
      "emailpull": "q9rbQHyQ70jluzHaJNQf2Im0EJPFOpO0Tj7lX9FltBs",
      "emailremove": "xFqM-kJs1GvFii-_virggRW3dIW03mxCGwdVha0a0qw"
    }
  },
  "InMail": {
    "manifest": "MtHsgfE1X3KoZ0mofzP4poyFW2qejyjYiEr0rQqiF3c",
    "engine": "cIYX8V30Yi2ZJ6MdLGYe9Is_urOnwwJo8_GUu5pjEnk",
    "codes": {
      "InMail_Configure": "-_76cmwmeF_sZKawFikBZg-99qErpghN1LZmqd6hwQ8",
      "InMail_GetLastMessage": "Wskw2wLMqhmm_cR-VzX_gNrEbjjgAPKjPedl-o1z7tg",
      "InMail_SearchLast": "QEqX19EljaK1oA0aYm1D98rzsXFUd-tgOkOp33Un4_Q",
      "InMail_FindMessage": "vqp5_aQymBJW3H967F1g0T7dLtC8LwlJtpgHLOqI2y4",
      "InMail_SearchOne": "zcwJfN_up328JVLQ805X9QozGyMGVvHhkyKfGigFc5c",
      "InMail_Search": "SMKipZZFo1olrTqsu0czDZTmG9ert0JA3944iIQAEDY",
      "InMail_GetMessage": "2kPH4atzsQp5nRG3lQ32Tz4fKGc81LcwpkyzEnc4144",
      "InMail_Count": "e5u7F1QkpU8bFaJAfkhyo3mWxQazGsQDCQeG8IyRsIk",
      "InMail_DelMessages": "lmhCKan9LAmLUiYsrRhoy6-XjkE32udIQGveqQ0QWBU",
      "InMail_CopyMessages": "aLCTBv7QpLbPfMNQI6X1uv2v61Rz55W636sf2S2nb8s",
      "InMail_MoveMessages": "nXY9OK12Pa7hWotwB9aGxYIqX7SP6kL_EoAd0Ev2xEA",
      "InMail_GetFlags": "JiqIN569Aw57T2xv7EgZEj22vaM4NBFMaAHyWkbLAS4",
      "InMail_SetFlags": "CgsWMaBrfQ9WIZ9Fu59aGg7SxXgJ3zrCOmd8sc2JTlc",
      "InMail_DelFlags": "x3DKdxDF79ddwMMv4xl4oIrRk0x557R0gqpQQHLSX4M",
      "InMail_GetBoxes": "dMPbEzbKFQ_VLGS3B19-YrIsYpyUxp0sAuL5exif5YE",
      "InMail_Status": "r6k1fiLR4BaUImHshsaHckA6HyFsyFspWf51G6QYSpU",
      "InMail_AddBox": "AZkhBwhhpldnvoGArhlIg_BTYuukI3QcF2CsAOOqtBQ",
      "InMail_RenameBox": "X9o8dXFayPz-yi-g2C9HjKc9Phj5t0pAIGGQsFDXlrI",
      "InMail_DelBox": "p7KVv3K_niMXsI0FEJAFAhIu7SbZ6FEuprfhvAjzCoQ",
      "InMail_Close": "iKiM4bIkcvkT9YjgGMzjTyqdITI9oBovfaKHJSAGoaI",
      "InMail_SetDebug": "bn0AI3CJBiBRlcgwHPmmexqWphaBoE8fRYlepbLm854"
    }
  },
  "SmtpClient": {
    "manifest": "gcQ0tMOlAzpBR7IdOZXmFhMD7wZKBdK3w2Pj1H6HVh8",
    "engine": "dE6B9kXjL1lhK61zEcSqQFCFTZWg1wMS6zI4o4o9wio",
    "codes": {
      "smtp_set_settings": "KT7hku8hha4mkcNK9Zvz2GHDM-rHfxqdJmVcGF8Xj6w",
      "smtp_send_mail": "L8wGOQKDFJYuNL6sX-1OqJT_-m4-jXsEhkKNUz5KPA8",
      "smtp_enable_debug": "EdLbm51jL7nZ-djj8sDLncztUWjxgc_tiDJwj9w30wc"
    }
  },
  "UserNotification": {
    "manifest": "Y3qhnhDnaFH4Wqt6LNKiaa70ZJvK6jIBQ8tgeoPbVs0",
    "engine": "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
    "codes": {
      "user_notification_web_interface_eval": "ZboLfOjqyDI_Au6oynSyn5aZNnBXgHFGI7gR9ksYqmU",
      "user_notification_user_input": "dBNzOd6r21q0q_-JbpqyI6vj9llReKcSa_OHq2sJxHs",
      "user_notification_manual_browser_control": "eEgNIaZKOG6A_Pms7STV0gJ6dv0GCY7DzZ9mJ7yqQYY"
    }
  },
  "Timezones": {
    "manifest": "GVrXRsttFE9gQl7GGxDBZGsMPgPng7BH64cyDVouIlE",
    "engine": "s_Z1iB4ncqsytfQ-5BZJFC1uvHXNG2sAYxjQS5-Jhmo",
    "codes": {
      "timezones_set_timezone": "GqfclYBw2iJzcCQKVIch13cJfoIVlWfDersgYvfiAvI",
      "timezones_ip_info": "XZh-XEbp3zL2Xk23W8NDLcGXWNYobCIrhXJVGnUQzyA",
      "timezones_set_geolocation": "tp-0MRlS5PYKUnL_gJejBCPQs417L4gYR3s7JS8UQ2s",
      "timezones_set_timezone_and_geolocation_by_ip": "92PgVvhWJnLxZdXiXH0pSuZywftjmhyK0LNQe-t1e-k"
    }
  }
};
const hash=s=>createHash('sha256').update(s).digest('base64url');
// 31.5.0 keeps the same local Ollama configuration and text chat contract.
// Match the complete release as a unit. The MCP form still has no provider,
// token, attachment or tool controls.
const ai315={
  manifest:'miXimATLefmjv-N27NO7mKQtUP7PHsSy48i0xGS-p-M',
  engine:'D_jAD2FjxsFg-1evC8bZnpGvEMz1Fri247vFfOIZ2o4',
  codes:{AiConfig:'d6nzjh9wPwp4ZhCoO6nd-Cw0bxum67r6AVz_up6tgQY',AiChat:approved.AI.codes.AiChat}
};

export async function reviewedModules(root,only) {
  const result=[];
  for(const [module,base] of Object.entries(approved)) {
    if(only && module!==only) continue;
    const dir=join(root,'modules',module);
    async function read(name) {
      if (!/^(?:(?:internal|instructions)\/(?:[\w-]+\/)?)?[\w.-]+\.(?:js|json)$/.test(name)) throw Error('Invalid template path');
      let parent=dir;
      for(const folder of name.split('/').slice(0,-1)) {
        parent=join(parent,folder);
        if(!(await lstat(parent)).isDirectory()) throw Error('Invalid module directory');
      }
      const path=join(dir,name),stat=await lstat(path);
      if(!stat.isFile() || stat.size>2000000) throw Error('Invalid module file');
      return (await readFile(path,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
    }
    try {
      if (!(await lstat(dir)).isDirectory()) continue;
      const manifest=await read('manifest.json');
      const signature=hash(manifest);
      const reference=module==='AI' && signature===ai315.manifest?ai315:base;
      if (signature!==reference.manifest) continue;
      const {actions,engine}=JSON.parse(manifest);
      if (hash((await Promise.all(engine.map(read))).join('\n'))!==reference.engine) continue;
      for(const [action,digest] of Object.entries(reference.codes)) {
        const a=actions.find(a=>a.name===action);
        if (!a || a.code?.length!==1) continue;
        const files=await Promise.all([a.interface,a.select,a.code[0].file].map(read)).catch(()=>null);
        if(files && hash([action,...files].join('\n'))===digest) result.push({action,module,source:files[2]});
      }
    } catch { /* Missing module or incompatible layout. */ }
  }
  return result;
}
