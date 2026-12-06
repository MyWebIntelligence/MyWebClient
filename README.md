# MyWebClient : Votre outil pour MyWebIntelligence

Bienvenue sur MyWebClient ! C'est une application web qui vous aide à travailler avec les données du projet [MyWebIntelligencePython](https://github.com/MyWebIntelligence/MyWebIntelligencePython). Imaginez que c'est une interface graphique pour nettoyer, organiser et analyser des informations.

**Important :** Avant d'utiliser MyWebClient, vous devez d'abord installer MyWebIntelligencePython et l'utiliser pour créer une base de données. MyWebClient a besoin de cette base de données pour fonctionner.

L'application se compose de deux parties qui tournent en même temps :
1.  Le **client ReactJS** : C'est l'interface que vous voyez et utilisez dans votre navigateur.
2.  Le **serveur API** : C'est un petit programme en arrière-plan qui permet au client de lire et écrire dans la base de données SQLite.

## Comment installer MyWebClient ?

Vous avez deux options pour installer MyWebClient : avec Docker (plus simple si vous connaissez déjà un peu) ou directement depuis le code source.

### Option 1 : Installation avec Docker Compose (recommandée)

Docker Compose se charge d'orchestrer le client et le serveur dans un même conteneur. Vous n'avez qu'à préparer les variables nécessaires, construire puis lancer l'ensemble.

**Pré-requis :**
* [Docker Desktop](https://www.docker.com/products/docker-desktop) (inclut Docker Compose sur macOS/Windows).  
* Sur Linux, installez également le plugin `docker compose` si besoin.

**Étapes d'installation ultra-simples :**

1. **Téléchargez le projet et placez-vous dans le dossier :**
   ```bash
   git clone https://github.com/MyWebIntelligence/MyWebClient.git
   cd MyWebClient
   ```

2. **Créez un fichier `.env` à la racine du projet** à partir du modèle `.env.example` (ou exportez ces variables dans votre terminal). Il indique à Docker Compose où trouver votre base `mwi.db`, porte le secret des sessions et permet d'override les options :
   ```bash
   cp .env.example .env
   ```
   ```bash
   # .env
   MWI_DATA_PATH=/chemin/vers/vos/donnees/mywi   # Doit contenir mwi.db
   JWT_SECRET=                                   # Obligatoire : secret des sessions, à générer vous-même
   ADMIN_PASSWORD=                               # Optionnel : mot de passe admin initial
   RESEND_API_KEY=                               # Optionnel : clef Resend pour l'emailing
   MWI_CLIENT_PORT=3000                          # Optionnel : port HTTP exposé côté client
   MWI_SERVER_PORT=5001                          # Optionnel : port de l'API Node.js
   ```
   > ⚠️ Le champ le plus important est `MWI_DATA_PATH`, qui doit pointer vers le dossier hébergeant `mwi.db` (généré par MyWebIntelligencePython). À l'intérieur du conteneur, la base est accessible via `/data/mwi.db`.

   > `JWT_SECRET` est obligatoire avec Docker Compose. Tant qu'elle est absente ou vide, les commandes `docker compose` de ce projet (`build`, `up`, `down`, `exec`, `cp`, `logs`) s'arrêtent sur l'erreur `required variable JWT_SECRET is missing a value`. Générez une valeur longue et aléatoire, par exemple avec `openssl rand -hex 32`, et ne la publiez jamais. Changer ce secret invalide les sessions ouvertes : chaque utilisateur doit se reconnecter. Toutes les variables sont décrites dans la section [Variables d'environnement](#variables-denvironnement).
   >
   > Sont exclus du contexte de build (`.dockerignore`), où qu'ils se trouvent dans le projet : les fichiers `.env` et `.env.*` (sauf le modèle `.env.example`), les bases SQLite (`*.db`, `*.sqlite` et leurs fichiers annexes) et `admin_password.txt` ; et, à la racine, les dossiers `data` et `Data`, `.Rhistory` et les journaux `*.log`. Ils n'entrent pas dans les images construites depuis ce dossier.

3. **Construisez l'image :**
   ```bash
   docker compose build
   ```
   La première construction peut prendre quelques minutes (installation des dépendances, build du frontend…).

4. **Démarrez l'application :**
   ```bash
   docker compose up
   ```
   Ajoutez `-d` si vous préférez lancer les services en arrière-plan.

5. **Accédez à l'interface web :**
   Ouvrez votre navigateur sur `http://localhost:3000` (ou sur le port que vous avez défini avec `MWI_CLIENT_PORT`).  
   L'API Node.js est exposée sur `http://localhost:5001`.

6. **Arrêter / redémarrer :**
   * Arrêter : `docker compose down`
   * Redémarrer après arrêt : `docker compose up`

Le moteur MyWebClient créera automatiquement un compte administrateur à la première exécution. Si vous n'avez pas défini `ADMIN_PASSWORD`, un mot de passe fort sera généré et stocké dans `admin_password.txt`.

### ⚠️ Dépannage : Backend qui ne démarre pas ou crash (RESEND_API_KEY)

Si le backend ne démarre pas et que vous voyez une erreur du type :
```
Error: Missing API key. Pass it to the constructor `new Resend("re_123")`
```
C'est que la variable d'environnement `RESEND_API_KEY` n'est pas définie.  
Depuis la version corrigée, ce n'est plus bloquant : le backend démarre même sans cette variable, mais la fonctionnalité de récupération de mot de passe par e-mail sera désactivée (l'API retournera une erreur 501 explicite sur /api/auth/recover).  
Avec Docker Compose, il suffit d'ajouter `RESEND_API_KEY=ma_cle_resend` dans votre `.env` (ou de la définir dans votre shell) puis de relancer `docker compose up`.

Si vous avez une ancienne version, mettez à jour le code ou appliquez le correctif décrit dans `server/src/authRoutes.js`.


### Option 2 : Installation depuis le code source

Cette méthode vous donne plus de contrôle mais demande d'installer quelques outils.

**Ce qu'il vous faut :**
*   [Git](https://git-scm.com/downloads) : Pour télécharger le code.
*   [NodeJS](https://nodejs.org/en/download/) (version 12.16 ou une version compatible) : C'est l'environnement qui fait tourner JavaScript côté serveur.
*   [Yarn](https://classic.yarnpkg.com/en/docs/install) (version 1.22 ou une version compatible) : C'est un gestionnaire de paquets pour les projets JavaScript, un peu comme un assistant qui télécharge et gère les outils dont le projet a besoin.
*   Avoir installé et configuré [MyWebIntelligencePython](https://github.com/MyWebIntelligence/MyWebIntelligencePython) et sa base de données.

**Étapes d'installation :**

1.  **Téléchargez le projet :**
    ```bash
    git clone https://github.com/MyWebIntelligence/MyWebClient.git
    ```

2.  **Allez dans le dossier du projet :**
    ```bash
    cd MyWebClient
    ```

3.  **Installez les dépendances (les outils nécessaires) :**
    Yarn va lire un fichier de configuration et télécharger tout ce qu'il faut.
    ```bash
    yarn install
    ```
    Cela installera les dépendances pour le serveur et aussi pour la partie client (l'interface graphique).

### Démarrer l'application (si installée depuis les sources)

Une fois que tout est installé (avec l'option 2) :

1.  Assurez-vous d'être toujours dans le dossier `MyWebClient`.
2.  Lancez cette commande :
    ```bash
    yarn standalone
    ```
    Cela va démarrer à la fois le serveur API et le client ReactJS.
3.  Ouvrez votre navigateur web et allez à l'adresse `http://localhost:3000`.

Le serveur API se lance aussi seul, directement avec `node` :

```bash
node server/src/initAdmin.js
node server/src/start.js
```

La première commande crée le compte `admin` s'il n'existe pas encore ; la seconde démarre le serveur API sur le port `5001` (ou sur celui de la variable `PORT`). Les deux lisent le fichier `.env` du dossier depuis lequel elles sont lancées. C'est aussi dans ce dossier que sont créés `admin.db` (sauf si `ADMIN_DB_PATH` indique un autre chemin) et `admin_password.txt`.

### Variables d'environnement

Le fichier `.env.example` liste toutes les variables, sans valeur. Copiez-le en `.env` et ne renseignez que celles dont vous avez besoin : une variable laissée vide garde sa valeur par défaut. Le fichier `.env` contient des secrets, il ne se partage pas et ne s'ajoute jamais à git.

| Variable | Rôle | Valeur par défaut | Obligatoire |
|---|---|---|---|
| `JWT_SECRET` | Secret qui signe les jetons de session. | Aucune avec Docker Compose. Hors Docker, une valeur de repli lisible dans le code source. | Oui avec Docker Compose. Hors Docker, à définir dès que le serveur est joignable par d'autres que vous. |
| `ADMIN_EMAIL` | Adresse e-mail du compte `admin` créé au premier lancement. | `admin@mywebclient.local` | Non |
| `ADMIN_PASSWORD` | Mot de passe du compte `admin` à sa création. | Mot de passe aléatoire, affiché dans la console et écrit dans `admin_password.txt` | Non |
| `ADMIN_DB_PATH` | Chemin du fichier de la base des comptes. Les fichiers Compose ne la déclarent pas : avec Docker Compose, laissez-la vide. Le fichier `admin_password.txt` s'écrit toujours dans le dossier de lancement, quel que soit ce chemin : il y remplace celui d'une autre base de comptes. | `admin.db` dans le dossier de lancement | Non |
| `DATA_ROOT` | Dossier où le serveur range les bases envoyées par le bouton Upload et d'où il sert les téléchargements. S'il manque, il est créé au premier envoi. Avec Docker Compose, gardez la valeur par défaut : `/data` est le point de montage de `MWI_DATA_PATH`. | `/data` | Non |
| `MAX_UPLOAD_SIZE_MB` | Taille maximale d'une base envoyée, en mégaoctets : un entier strictement positif. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `1100` | Non |
| `DOWNLOAD_IDLE_TIMEOUT_S` | Délai d'inactivité d'un téléchargement, en secondes : un entier strictement positif, `2147483` au plus (la plus longue durée qu'une minuterie de Node.js accepte, un peu moins de 25 jours). Quand le client ne lit plus rien pendant ce délai, le serveur ferme la connexion, au plus tard au bout du double. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `120` | Non |
| `RESEND_API_KEY` | Clé de l'API Resend, pour les e-mails de récupération de mot de passe. Lue dans `.env` par `node server/src/start.js` comme par `yarn server` : dès qu'elle est définie, la récupération envoie réellement un e-mail. | Aucune : la récupération par e-mail répond par une erreur 501 | Non |
| `PORT` | Port d'écoute du serveur API. Avec Docker Compose, gardez la valeur par défaut : les fichiers Compose publient le port 5001 du conteneur. | `5001` | Non |
| `NODE_ENV` | Avec la valeur `production`, le serveur sert l'interface compilée (`client/build`) ; sinon il sert `client/public`. Les fichiers Compose la fixent eux-mêmes. | Non définie | Non |
| `MWI_DATA_PATH` | Docker Compose seulement : dossier de votre machine monté sur `/data`, qui doit contenir `mwi.db`. | `./data` | Non |
| `MWI_CLIENT_PORT` | Docker Compose seulement (`docker-compose.yml`) : port de votre machine pour l'interface. | `3000` | Non |
| `MWI_SERVER_PORT` | Docker Compose seulement : port de votre machine pour le serveur API. | `5001` | Non |

### Envoi et téléchargement d'une base

Les boutons Upload et Download de l'interface appellent deux routes réservées aux utilisateurs connectés.

Un seul serveur doit utiliser un `DATA_ROOT` donné : la limite des téléchargements et le ménage décrits plus bas ne valent que pour le serveur qui les applique.

**Envoi.** Le fichier porte l'extension `.db` ou `.sqlite`. Le serveur répond par une erreur 400 quand son nom commence par un point, contient un guillemet double ou un caractère invisible (caractère de contrôle, saut de ligne, espace sans chasse, marque d'inversion du sens d'écriture, séparateur de ligne ou de paragraphe), n'a que des espaces avant son extension, ou dépasse 200 octets en UTF-8. Quand le nom arrive avec un chemin (`dossier/base.db`), le formulaire n'en garde que la fin (`base.db`). La taille est limitée par `MAX_UPLOAD_SIZE_MB` (1100 Mo par défaut) : un fichier de cette taille exactement est accepté ; au-delà, le serveur répond par une erreur 413 et ne garde rien du fichier. Le fichier s'écrit d'abord sous un nom temporaire (`.upload-….part`) dans `DATA_ROOT`, et ne prend son nom qu'une fois reçu en entier. Si ce nom est déjà pris, le fichier présent n'est pas écrasé : le nouveau reçoit un suffixe d'horodatage.

**Téléchargement.** Le serveur n'envoie pas le fichier de la base tel quel : il en fait d'abord un instantané, par une copie de ses pages (API de sauvegarde de SQLite), qui porte aussi les écritures récentes encore rangées dans le fichier `-wal`. Le fichier de la base d'origine n'est pas modifié ; pour une base en mode WAL, SQLite peut seulement créer à côté de lui ses fichiers `-wal` et `-shm`. La copie reçue se suffit à elle-même : aucun fichier `-wal` ne l'accompagne. La copie ne relit pas le contenu des pages : elle rend la base telle qu'elle est.

L'instantané s'écrit dans `DATA_ROOT/.snapshots`, qui doit donc être inscriptible, et y occupe, le temps de l'envoi, la taille de la base et de son fichier `-wal`. Il faut cet espace pour chaque téléchargement en cours, et le serveur en sert deux à la fois au plus : gardez libre deux fois la taille de votre plus grosse base. L'instantané est supprimé à la fin de l'envoi, et aussi quand l'envoi échoue ou que le navigateur coupe. Un client qui ne lit plus rien pendant `DOWNLOAD_IDLE_TIMEOUT_S` secondes (120 par défaut) est déconnecté, au plus tard au bout du double de ce délai. Un téléchargement n'a en revanche pas de durée maximale, une base de plusieurs gigaoctets sur une liaison lente restant un usage légitime : deux téléchargements, même lents, occupent les deux places tant qu'ils durent, et tout autre téléchargement reçoit une erreur 503 pendant ce temps.

Quand le serveur ne peut pas servir la base, sa réponse dit pourquoi :

| Réponse | Sens |
|---|---|
| 422 | Le fichier n'est pas une base SQLite lisible : son en-tête manque ou est abîmé, ou le fichier est coupé. Le serveur ne le supprime pas : il reste sur le disque. |
| 503 | Réessayer plus tard. Soit un autre programme tient la base (nouvel essai après 5 secondes), soit deux téléchargements sont déjà en cours (après 30 secondes), soit le dossier de données n'est pas inscriptible, ce que seul l'administrateur peut corriger. |
| 507 | L'espace libre de `DATA_ROOT` ne suffit pas à la copie. Rien n'est écrit. |

Un arrêt du serveur pendant un transfert peut laisser un envoi partiel (`.upload-….part`) ou un instantané. Ces restes partent au transfert suivant, une heure après leur dernière écriture.

### Lancer les tests

Les tests du serveur utilisent le lanceur de tests intégré à Node.js (version 20 ou suivante), sans dépendance supplémentaire :

```bash
yarn test
```

Ils travaillent sur des bases temporaires, créées dans le dossier temporaire du système, et démarrent le serveur sur l'adresse locale `127.0.0.1`. Un seul fichier, `server/test/launch.test.js`, lance le vrai point d'entrée, qui écoute sur toutes les interfaces le temps du test. Les tests de l'interface se lancent à part :

```bash
CI=true yarn --cwd client test
```

## Authentification : Votre Compte Administrateur Initial

Lors du tout premier lancement de MyWebClient (que ce soit avec Docker ou depuis les sources), un compte administrateur est automatiquement créé pour vous permettre de vous connecter. Voici comment cela fonctionne :

*   **Identifiant :** L'identifiant de ce premier compte administrateur est toujours `admin`. Vous n'avez pas besoin de le choisir, il est défini par défaut. Il n'y a pas d'adresse e-mail associée à ce compte administrateur initial.

*   **Mot de passe :** Vous avez deux scénarios pour le mot de passe :
    1.  **Mot de passe généré automatiquement (comportement par défaut) :**
        Si vous ne spécifiez rien de particulier, l'application va :
        *   Créer un mot de passe **aléatoire et sécurisé** pour le compte `admin`.
        *   Afficher ce mot de passe dans la **console** (le terminal où vous avez lancé la commande `docker compose up` ou `yarn standalone`). **Notez-le bien !**
        *   L'application (via son script d'initialisation) sauvegardera également ce mot de passe dans un fichier nommé `admin_password.txt`. Ce fichier sera situé à la racine du dossier `MyWebClient` (ou dans `/app/admin_password.txt` si vous utilisez Docker). Il est créé pour votre commodité et n'est pas accessible directement via une requête web.
        L'installation se poursuivra normalement avec ce mot de passe généré.

### Comment retrouver le mot de passe administrateur ?

Si vous avez oublié le mot de passe généré lors du premier lancement, ou si vous ne l'avez pas noté, vous pouvez le retrouver :

*   **En mode standalone (avec `yarn standalone`) :**
    Le mot de passe est stocké dans le fichier `admin_password.txt` à la racine de votre projet `MyWebClient`. Vous pouvez l'ouvrir avec un éditeur de texte ou l'afficher dans votre terminal :
    ```bash
    cat admin_password.txt
    ```
    Le contenu sera sous la forme `admin:VOTRE_MOT_DE_PASSE`.

*   **Avec Docker Compose :**
    Le fichier `admin_password.txt` se trouve à l'intérieur du conteneur Docker, au chemin `/app/admin_password.txt`.  
    Pour lire son contenu, utilisez la commande :
    ```bash
    docker compose exec mywebclient cat /app/admin_password.txt
    ```
    Cela affichera `admin:VOTRE_MOT_DE_PASSE` dans votre terminal.

    Pour le copier sur votre machine hôte :
    ```bash
    docker compose cp mywebclient:/app/admin_password.txt ./admin_password.txt
    ```

    Vous pouvez également consulter les logs de démarrage du conteneur, car le mot de passe y est affiché lors de sa création :
    ```bash
    docker compose logs -f mywebclient
    ```
    Recherchez une ligne similaire à :  
    `Mot de passe admin généré : VOTRE_MOT_DE_PASSE`

    2.  **Choisir votre propre mot de passe (Optionnel, lors de la première installation uniquement) :**
        Si vous préférez définir vous-même le mot de passe du compte `admin` **dès la création**, vous pouvez le faire en utilisant la variable d'environnement `ADMIN_PASSWORD` *avant* de lancer l'application pour la première fois. L'application utilisera alors le mot de passe que vous avez fourni.
        **Attention :** Cette option n'est valable que pour la création initiale du compte. Si un compte `admin` existe déjà, cette variable sera ignorée.

**En résumé :** L'application s'assure toujours qu'un compte `admin` existe avec un mot de passe. Si vous ne fournissez pas de mot de passe via `ADMIN_PASSWORD` lors du premier lancement, un mot de passe sécurisé sera automatiquement généré pour vous. L'installation ne sera pas bloquée.

Voici comment spécifier `ADMIN_PASSWORD` si vous choisissez cette option :

*   **Avec Docker Compose :**
    Ajoutez `ADMIN_PASSWORD=MonMotDePasseSecret` dans votre fichier `.env` (ou exportez la variable avant `docker compose up`). Le mot de passe sera pris en compte lors du premier lancement.

*   **Depuis les sources (avec `yarn standalone`) :**
    Définissez la variable d'environnement `ADMIN_PASSWORD` avant de lancer la commande.
    Exemple (sur Linux/macOS) :
    ```bash
    ADMIN_PASSWORD=MonMotDePasseSecret yarn standalone
    ```
    Exemple (sur Windows avec PowerShell) :
    ```powershell
    $env:ADMIN_PASSWORD="MonMotDePasseSecret"; yarn standalone
    ```
    Ou, vous pouvez aussi passer le mot de passe directement au script qui initialise l'administrateur (c'est un peu plus technique) :
    ```bash
    node server/src/initAdmin.js MonMotDePasseSecret
    ```
    Puis lancez `yarn standalone`.

**Important :** Si un compte admin existe déjà, ces méthodes pour définir le mot de passe ne fonctionneront pas. Elles servent uniquement lors de la *création* du premier compte.

## Commandes Docker utiles

*   **Voir les conteneurs Docker qui tournent :**
    Utile pour connaître l'ID de votre conteneur `mwiclient` s'il est en cours d'exécution.
    ```bash
    docker ps
    ```
*   **Arrêter le conteneur :**
    ```bash
    docker stop mwiclient
    ```
*   **Redémarrer un conteneur arrêté :**
    ```bash
    docker start mwiclient
    ```
*   **Voir les logs (messages) du conteneur :**
    Si quelque chose ne va pas, les messages d'erreur sont souvent ici.
    ```bash
    docker logs mwiclient
    ```

C'est tout ! Vous devriez maintenant être capable d'installer et de lancer MyWebClient. N'hésitez pas à relire attentivement les étapes, surtout celle concernant le chemin vers vos données (`-v /chemin/vers/vos/donnees/mywi:/data`) car c'est une source fréquente de petits soucis au début.
