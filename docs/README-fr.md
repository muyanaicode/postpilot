# PostPilot

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-muyanaicode-postpilot-af719316/badge.svg)](https://www.tensorblock.co/mcp/servers/github-muyanaicode-postpilot-af719316)

> Extension de navigateur pour publier sur plusieurs plateformes, locale d'abord
> Fork personnel de MultiPost-Extension (licence Apache-2.0)

[English](../README.md) | [中文](README-zh.md) | [日本語](README-jp.md) | [Français](README-fr.md) | [한국어](README-kr.md)

## Présentation

PostPilot est une extension personnelle pour Chrome/Edge (Manifest V3) issue de MultiPost-Extension, utilisée localement en mode « Charger l'extension non empaquetée ».

- **Sans connexion, sans inscription, sans clé API** : aucune gestion de compte, aucun envoi de compte, de liste de plateformes ni de résultat de publication, et aucune communication avec les services en ligne d'origine.
- **Aucun service cloud** : les accès au tableau de bord web et à l'éditeur en ligne d'origine ont été supprimés ; l'interface et le flux de publication restent entièrement dans l'extension.
- **Sessions de plateformes existantes** : l'extension ne fait que remplir l'éditeur de chaque plateforme. Par défaut, tout reste en **brouillon** ; c'est vous qui validez la publication depuis la plateforme.
- **Domaines de confiance** : seuls les sites que vous autorisez explicitement peuvent appeler l'API de publication de l'extension. Aucun domaine n'est pré-approuvé.

## Fonctionnalités

- Trois types de contenus (post dynamique, article, vidéo) édités une fois et distribués sur plusieurs plateformes (WeChat / Canaux WeChat / Zhihu / Douyin / Xiaohongshu / bilibili / Juejin / CSDN / YouTube / LinkedIn, etc.), hors Weibo, Instagram et Facebook.
- Contrôle et adaptation avant publication (titre, contenu, tags, images) et adaptation IA optionnelle (votre propre clé vers toute API compatible OpenAI, ou une passerelle auto-hébergée).
- Éditeur local + fenêtre de confirmation : suivi des onglets par plateforme, rechargement, fermeture ; surveillance des sessions de connexion.
- Notifications Webhook personnalisées (bots Feishu / WeCom / DingTalk) exécutées en arrière-plan, sans ouvrir de page web.
- Import d'articles : extraction du contenu et de la couverture de la page courante pour créer un brouillon éditable.

## Installation et build

```bash
npx pnpm@10 install --frozen-lockfile
pnpm build            # sortie : build/chrome-mv3-prod
```

Chrome/Edge → `chrome://extensions` → activer le « Mode développeur » → « Charger l'extension non empaquetée » → sélectionner `build/chrome-mv3-prod`.

Développement : `pnpm dev`, puis charger `build/chrome-mv3-dev`.

Vérification locale : `node src/postpilot/selfcheck.ts`.

## Amont et licence

- Projet amont : [leaper-one/MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension)
- L'amont et ce fork sont publiés sous licence Apache-2.0 ; ce fork conserve les mentions de copyright et d'attribution. Voir [LICENSE](../LICENSE).
