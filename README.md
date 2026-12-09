# MyWebClient : Votre outil pour MyWebIntelligence

Bienvenue sur MyWebClient ! C'est une application web qui vous aide à travailler avec les données du projet [MyWebIntelligencePython](https://github.com/MyWebIntelligence/MyWebIntelligencePython). Imaginez que c'est une interface graphique pour nettoyer, organiser et analyser des informations.

**Important :** Avant d'utiliser MyWebClient, vous devez d'abord installer MyWebIntelligencePython et l'utiliser pour créer une base de données. MyWebClient a besoin de cette base de données pour fonctionner.

La branche de référence du dépôt est `update2025` ; `master` porte une ligne antérieure de l'application, sans écran de connexion.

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
   JWT_SECRET=                                   # Obligatoire : secret des sessions, 32 caractères (points de code) au moins, à générer vous-même
   ADMIN_PASSWORD=                               # Mot de passe admin initial : optionnel en développement, obligatoire au premier lancement de l'image de production
   MWI_CLIENT_PORT=3000                          # Optionnel : port HTTP exposé côté client, sur 127.0.0.1
   MWI_SERVER_PORT=5001                          # Optionnel : port de l'API Node.js, sur 127.0.0.1
   ```
   > ⚠️ Le champ le plus important est `MWI_DATA_PATH`, qui doit pointer vers le dossier hébergeant `mwi.db` (généré par MyWebIntelligencePython). À l'intérieur du conteneur, la base est accessible via `/data/mwi.db` : dans l'interface, désignez-la par ce chemin ou par son seul nom, `mwi.db` (voir [Connexion à une base](#connexion-à-une-base)).

   > `JWT_SECRET` est obligatoire partout, avec Docker comme sans, et compte au moins 32 caractères, comptés en points de code (un émoji compte pour un), sans être faite que d'espaces : sinon, le serveur refuse de démarrer. Avec Docker Compose, tant qu'elle est absente ou vide, les commandes `docker compose` de ce projet (`build`, `up`, `down`, `exec`, `cp`, `logs`) s'arrêtent sur l'erreur `required variable JWT_SECRET is missing a value`. Générez une valeur longue et aléatoire, par exemple avec `openssl rand -hex 32`, et ne la publiez jamais. Changer ce secret ferme d'un coup toutes les sessions ouvertes : chaque utilisateur doit se reconnecter. Toutes les variables sont décrites dans la section [Variables d'environnement](#variables-denvironnement).
   >
   > Le contexte de build ne reçoit que ce que les images copient : `.dockerignore` refuse tout, puis reprend `package.json`, `yarn.lock`, `client/package.json`, `client/yarn.lock`, `client/index.html`, `client/vite.config.mjs`, `client/public`, `client/src` et `server/src`. Même dans ces dossiers, les fichiers `.env` et `.env.*`, les bases SQLite (`*.db`, `*.sqlite` et leurs fichiers annexes), le fichier de mot de passe des anciennes versions, les journaux `*.log`, les restes d'un transfert et les dossiers `node_modules` restent dehors. Ni `.env`, ni `admin.db`, ni vos données, ni l'historique git n'entrent dans une image construite depuis ce dossier. Une image construite avant cette règle a pu les embarquer : supprimez-la (`docker image ls`, puis `docker image rm`) et renouvelez les secrets qu'elle portait.

3. **Construisez l'image :**
   ```bash
   docker compose build
   ```
   Cette commande construit l'image de développement (`docker-compose.yml`). Pour l'image de production : `docker compose -f docker-compose.prod.yml build`. La première construction peut prendre quelques minutes (installation des dépendances, build du frontend…).

4. **Démarrez l'application :**
   ```bash
   docker compose up
   ```
   Ajoutez `-d` si vous préférez lancer les services en arrière-plan. Pour l'image de production : `docker compose -f docker-compose.prod.yml up -d`.

5. **Accédez à l'interface web :**
   En développement, ouvrez votre navigateur sur `http://127.0.0.1:3000` (ou sur le port que vous avez défini avec `MWI_CLIENT_PORT`) ; l'API Node.js répond sur `http://127.0.0.1:5001`. En production, le serveur sert l'interface construite et l'API sur `http://127.0.0.1:5001` (ou sur le port de `MWI_SERVER_PORT`). Les deux fichiers Compose ne publient leurs ports que sur `127.0.0.1` : seul ce poste joint l'application, une autre machine n'y accède pas.

6. **Arrêter / redémarrer :**
   * Arrêter : `docker compose down`
   * Redémarrer après arrêt : `docker compose up`

**Les deux fichiers Compose.**

* `docker-compose.yml`, pour le développement : l'image `Dockerfile` tourne en root, le dossier du projet y est monté sur `/app`, et `yarn standalone` y lance l'interface de développement (port 3000) et le serveur (port 5001), que nodemon relance à chaque modification. Les comptes vivent dans le volume nommé `mywebclient_state_dev`. Le conteneur lit le fichier `.env` du dossier qu'il monte : un `PORT` défini là y déplace le serveur hors du port publié ; laissez `PORT` vide si vous utilisez ce fichier. Les paquets installés dans l'image, ceux de la racine et ceux de l'interface, vivent dans les volumes nommés `node_modules` et `client_node_modules`, montés par-dessus ceux du dossier du projet. Docker ne copie les fichiers de l'image dans un volume que s'il est vide quand un conteneur le monte : après un changement de `yarn.lock` ou de `client/yarn.lock`, l'image reconstruite porte les nouveaux paquets, mais le conteneur garde ceux des volumes. Après un tel changement, supprimez ces deux volumes et reconstruisez l'image avant de relancer : `docker compose down`, puis `docker volume rm mywebclient_node_modules mywebclient_client_node_modules` (noms préfixés par celui du dossier, voir plus bas), puis `docker compose build`, puis `docker compose up` ; `docker compose up --build` enchaîne les deux dernières. `docker compose up` seul ne reconstruit pas une image existante. `docker compose down -v` supprime aussi les deux volumes, mais avec celui des comptes de développement.
* `docker-compose.prod.yml`, pour l'usage courant : l'image `Dockerfile.prod`, construite en deux étapes, ne garde que le serveur, ses dépendances et l'interface construite. Le serveur y est lancé par `node`, directement, sous un utilisateur qui n'est pas root (UID 10001, réglable par l'argument de build `APP_UID`), et sous le processus d'init que pose `init: true`, qui transmet à `node` le signal de `docker stop`. Les comptes vivent dans le volume nommé `mywebclient_state`, à `/state/admin.db` dans le conteneur : ils survivent à la recréation du conteneur, et `docker compose down -v` les efface. Un contrôle de santé demande la page d'accueil au serveur ; `docker compose ps` en affiche l'état. Hors Compose, lancez l'image avec `docker run --init`, pour que `node` ne soit pas le processus 1 du conteneur. Sur un hôte Linux, le dossier de `MWI_DATA_PATH` doit être inscriptible par l'UID 10001 : le serveur y range les bases envoyées et les instantanés des téléchargements.

Docker Compose prend le nom du dossier pour préfixe : le volume des comptes de production s'appelle par exemple `mywebclient_mywebclient_state` (`docker volume ls`). Les fichiers Compose ne transmettent au conteneur ni `PORT`, ni `DATA_ROOT`, ni `ADMIN_DB_PATH` du fichier `.env` : ils fixent eux-mêmes `DATA_ROOT` à `/data`, point de montage de `MWI_DATA_PATH`, et `ADMIN_DB_PATH` à `/state/admin.db`.

Au premier lancement, le conteneur crée le compte `admin` (voir [Authentification](#authentification--votre-compte-administrateur-initial)). L'image de production exige pour cela `ADMIN_PASSWORD` : sans elle, la création s'arrête sur une erreur qui nomme la variable, et le conteneur redémarre en boucle (`restart: always`) jusqu'à ce qu'elle soit fournie. Une fois le compte créé, elle n'est plus lue.

**Garder les comptes d'une version précédente.** Avec `docker-compose.prod.yml`, ces versions gardaient `admin.db` dans le conteneur, à `/app/admin.db`, que sa recréation efface. Avant de reconstruire, copiez le fichier sur votre machine depuis le conteneur encore présent :

```bash
docker compose -f docker-compose.prod.yml cp mywebclient:/app/admin.db "$HOME/admin.db.sauvegarde"
```

puis construisez la nouvelle image et, avant son premier lancement, déposez le fichier dans le volume des comptes, sous l'utilisateur de cette image (lancée avant la construction, la commande tournerait sous l'ancienne image, en root, et la nouvelle ne pourrait plus écrire `admin.db`) :

```bash
docker compose -f docker-compose.prod.yml build
```

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps -v "$HOME/admin.db.sauvegarde:/backup/admin.db:ro" --entrypoint sh mywebclient -c "cp /backup/admin.db /state/admin.db"
```

Avec `docker-compose.yml`, `/app` est le dossier du projet, monté dans le conteneur : les comptes de ces versions sont dans le fichier `admin.db` de ce dossier, que la recréation garde mais que le conteneur de développement ne lit plus. Pour les garder, déposez-le dans le volume `mywebclient_state_dev` avant le premier lancement :

```bash
docker compose run --rm --no-deps --entrypoint sh mywebclient -c "cp /app/admin.db /state/admin.db"
```

### Option 2 : Installation depuis le code source

Cette méthode vous donne plus de contrôle mais demande d'installer quelques outils.

**Ce qu'il vous faut :**
*   [Git](https://git-scm.com/downloads) : Pour télécharger le code.
*   [NodeJS](https://nodejs.org/en/download/) (20.19 ou suivante dans la ligne 20, 22.13 ou suivante dans la ligne 22, ou 24 et suivantes : les versions qu'admettent Vite, vitest et jsdom ; le projet est vérifié sous 20.19.2 et 26.3.1) : C'est l'environnement qui fait tourner JavaScript côté serveur.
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
3.  Ouvrez votre navigateur web et allez à l'adresse `http://127.0.0.1:3000`.

`yarn standalone` lance `yarn server` et `yarn client`. Le second démarre le serveur de développement de l'interface, Vite, sur le port 3000 de `127.0.0.1`, ou de l'adresse de `HOST` ; il s'arrête si ce port est déjà pris, et relaie au serveur API, `http://127.0.0.1:5001`, le chemin `/api` et tout chemin qui commence par `/api/`. Cette cible est fixe : en développement, laissez `PORT` vide ou à `5001`, et `HOST` à `127.0.0.1` ou `0.0.0.0`, dans l'environnement comme dans `.env` ; sur un autre port ou une autre adresse, le serveur API reste hors de portée du relais, et chaque appel à `/api` échoue. Hors production, le serveur API ne sert aucune page : l'interface s'ouvre sur le port 3000.

Le serveur API se lance aussi seul, directement avec `node` :

```bash
node server/src/initAdmin.js
node server/src/start.js
```

La première commande crée le compte `admin` s'il n'existe pas encore ; la seconde démarre le serveur API sur le port `5001` (ou sur celui de la variable `PORT`) et sur l'adresse `127.0.0.1` (ou sur celle de la variable `HOST`). `yarn start` lance la seconde ; `yarn server` enchaîne les deux, puis relance le serveur à chaque modification d'un fichier (nodemon). Les deux commandes lisent le fichier `.env` du dossier depuis lequel elles sont lancées, ou celui que nomme la variable `DOTENV_CONFIG_PATH`. C'est aussi dans ce dossier que `admin.db` est créé, sauf si `ADMIN_DB_PATH` indique un autre chemin.

La ligne de démarrage, `Listening on port 5001, host 127.0.0.1`, donne le port et l'adresse que le serveur a réellement ouverts. Sans `HOST`, seul ce poste joint le serveur : une instance que d'autres postes doivent joindre demande `HOST=0.0.0.0`.

Le serveur refuse de démarrer sans `JWT_SECRET` d'au moins 32 caractères (points de code), qui ne soit pas faite que d'espaces, lue dans l'environnement ou dans ce fichier `.env` : il s'arrête sur une erreur qui nomme la variable et la règle, sans jamais afficher sa valeur. Avec `yarn standalone`, le serveur reste alors arrêté, nodemon attendant une modification de fichier : renseignez `JWT_SECRET`, puis relancez la commande.

### Variables d'environnement

Le fichier `.env.example` liste toutes les variables, sans valeur. Copiez-le en `.env` et ne renseignez que celles dont vous avez besoin : une variable laissée vide garde sa valeur par défaut, sauf `JWT_SECRET`, qui n'en a pas et doit être renseignée. Le fichier `.env` contient des secrets, il ne se partage pas et ne s'ajoute jamais à git.

| Variable | Rôle | Valeur par défaut | Obligatoire |
|---|---|---|---|
| `JWT_SECRET` | Secret qui signe et vérifie les jetons de session (algorithme HS256), obligatoire avec Docker comme sans : 32 caractères au moins, comptés en points de code (un caractère hors du plan de base, un émoji par exemple, compte pour un), et pas seulement des espaces. Sans elle, ou plus courte, ou faite d'espaces, le serveur refuse de démarrer, sur une erreur qui nomme la variable et la règle sans afficher sa valeur. Seule variable qu'une valeur vide ne ramène pas à un défaut. La changer ferme toutes les sessions ouvertes : chaque utilisateur se reconnecte. | Aucune | Oui |
| `ADMIN_EMAIL` | Adresse e-mail du compte `admin` créé au premier lancement. | `admin@mywebclient.local` | Non |
| `ADMIN_PASSWORD` | Mot de passe du compte `admin` à sa création, jamais affiché. Sans compte `admin`, il est obligatoire quand `NODE_ENV` vaut `production`, l'image de production comprise : `initAdmin.js` sort alors en erreur (code 1) sur un message qui nomme la variable. Un compte déjà présent ne l'exige pas. | Hors production : mot de passe aléatoire, affiché une seule fois sur la sortie d'erreur et écrit nulle part. En production : aucun | En production, à la création du compte `admin` |
| `ADMIN_DB_PATH` | Chemin du fichier de la base des comptes. Les fichiers Compose la fixent eux-mêmes à `/state/admin.db`, sur un volume nommé : la valeur du fichier `.env` n'entre pas dans le conteneur. | `admin.db` dans le dossier de lancement | Non |
| `DATA_ROOT` | Dossier des bases du moteur : le serveur ne se connecte qu'à un fichier `.db` ou `.sqlite` placé directement dans ce dossier, y range les bases envoyées par le bouton Upload et en sert les téléchargements. S'il manque, il est créé au premier envoi ; d'ici là, une connexion répond par une erreur 500 qui demande un dossier existant. Les fichiers Compose la fixent eux-mêmes à `/data`, point de montage de `MWI_DATA_PATH` : la valeur du fichier `.env` n'entre pas dans le conteneur. Hors Docker, définissez-la, de préférence par un chemin absolu : `/data` n'existe pas sur la plupart des postes, et un chemin relatif se lit depuis le dossier où le serveur est lancé. | `/data` | Non |
| `DB_BUSY_TIMEOUT_MS` | Attente d'une instruction SQL sur une base qu'un autre programme tient verrouillée (une écriture ; aussi une lecture et la première ouverture quand le verrou interdit la lecture), en millisecondes : un entier strictement positif, `2147483647` au plus (la plus longue attente que SQLite accepte ; au-delà, il n'attendrait plus du tout). Passé ce délai, le serveur répond par une erreur 503, à une lecture comme à une écriture (voir le paragraphe Base occupée, sous [Connexion à une base](#connexion-à-une-base)). Lue à l'ouverture de chaque connexion, celle d'une base à sa première requête puis gardée, et celle de chaque écriture d'annotation faite en transaction : un changement vaut au redémarrage du serveur. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `5000` | Non |
| `MAX_UPLOAD_SIZE_MB` | Taille maximale d'une base envoyée, en mégaoctets : un entier strictement positif. L'envoi doit arriver en entier dans le délai de `REQUEST_TIMEOUT_MS`. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `1100` | Non |
| `REQUEST_TIMEOUT_MS` | Délai dans lequel un client doit envoyer une requête entière, corps compris, en millisecondes : un entier strictement positif. Au-delà, la requête est coupée. Un envoi de `MAX_UPLOAD_SIZE_MB` doit tenir dans ce délai : celui de Node.js, `300000` (cinq minutes), demanderait 3,7 Mo/s pour 1100 Mo. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `3600000` (une heure) | Non |
| `DOWNLOAD_IDLE_TIMEOUT_S` | Délai d'inactivité d'un téléchargement, en secondes : un entier strictement positif, `2147483` au plus (la plus longue durée qu'une minuterie de Node.js accepte, un peu moins de 25 jours). Quand le client ne lit plus rien pendant ce délai, le serveur ferme la connexion, au plus tard au bout du double. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `120` | Non |
| `AUTH_RATE_LIMIT_MAX` | Tentatives de connexion admises par adresse et par fenêtre : un entier strictement positif. Au-delà, `POST /api/auth/login` répond par une erreur 429, avec l'en-tête `Retry-After`, jusqu'à la fin de la fenêtre ; la tentative refusée ne touche pas la base des comptes. Derrière un relais, ou par le port publié d'un conteneur quand Docker masque l'adresse du client, tous les clients partagent une même adresse, donc cette limite. Le décompte vit en mémoire et se perd au redémarrage. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `10` | Non |
| `AUTH_RATE_LIMIT_WINDOW_MS` | Durée de cette fenêtre, en millisecondes : un entier strictement positif. Elle s'ouvre à la première tentative d'une adresse. Toute autre valeur est signalée dans le journal du serveur et laisse la valeur par défaut. | `60000` (une minute) | Non |
| `PORT` | Port d'écoute du serveur API ; `0` laisse le système choisir un port libre, que la ligne de démarrage donne. Les fichiers Compose ne la transmettent pas : le serveur du conteneur écoute sur `5001`, le port qu'ils publient. Le conteneur de développement lit toutefois le fichier `.env` du dossier, qu'il monte : un `PORT` défini là l'écarte du port publié. | `5001` | Non |
| `HOST` | Adresse d'écoute du serveur API. Posée dans l'environnement de `yarn client` ou de `yarn standalone`, et non dans `.env`, que seul le serveur lit, elle fixe aussi celle du serveur de développement de l'interface (port 3000). `127.0.0.1` : seul ce poste le joint. `0.0.0.0` : toutes les interfaces, ce qu'il faut à un conteneur dont le port est publié ; l'image de production la fixe ainsi pour le serveur, `docker-compose.yml` pour les deux. | `127.0.0.1` | Non |
| `NODE_ENV` | Avec la valeur `production`, le serveur sert l'interface compilée (`client/build`), et répond par une erreur 404 tant qu'elle n'est pas construite ; sinon il ne sert aucune page, et le serveur de développement de Vite sert l'interface. En production, `initAdmin.js` ne génère aucun mot de passe (voir `ADMIN_PASSWORD`). Les fichiers Compose la fixent eux-mêmes. | Non définie | Non |
| `MWI_DATA_PATH` | Docker Compose seulement : dossier de votre machine monté sur `/data`, qui doit contenir `mwi.db`. | `./data` | Non |
| `MWI_CLIENT_PORT` | Docker Compose seulement (`docker-compose.yml`) : port de votre machine pour l'interface, publié sur `127.0.0.1`. | `3000` | Non |
| `MWI_SERVER_PORT` | Docker Compose seulement : port de votre machine pour le serveur API, publié sur `127.0.0.1`. | `5001` | Non |

### Connexion à une base

**Jeton.** Toute route sous `/api`, hors `/api/auth`, exige le jeton de session (en-tête `Authorization: Bearer …`), que l'interface joint d'elle-même une fois le compte connecté. Sans jeton valide, ou avec un jeton expiré (il vaut sept jours), le serveur répond par une erreur 401.

**Rôles.** Le rôle est celui que porte le jeton, inscrit à son émission : le serveur ne relit pas la base des comptes à chaque requête. Un jeton déjà émis garde donc son rôle jusqu'à son expiration, sept jours au plus, même si le rôle du compte change entre-temps. Pour retirer un droit sans attendre, changez `JWT_SECRET` et redémarrez le serveur : toutes les sessions se ferment, et chaque compte se reconnecte avec son rôle à jour.

| Rôle | Gestes permis |
|---|---|
| `user` | Lectures, connexion à une base, annotation (texte lisible, tags et contenus tagués, y compris leur suppression). |
| `admin` | Ceux d'un compte `user`, plus la suppression d'expressions (`POST /api/deleteExpression`), l'envoi d'une base (`POST /api/db/upload`) et son téléchargement (`GET` et `HEAD /api/db/download`). Un compte `user` reçoit une erreur 403 sur ces routes. |

**Désignation.** Saisissez dans le champ de l'interface le nom du fichier de la base (`mwi.db`), ou son chemin absolu (`/data/mwi.db`) : le fichier porte l'extension `.db` ou `.sqlite` (l'envoi n'accepte que `.db`), et se trouve directement dans `DATA_ROOT`, pas dans un sous-dossier. L'interface l'envoie par `POST /api/connect`, corps `{"db": "/data/mwi.db"}` ; le serveur répond le nom du fichier qu'il a trouvé, `{"database": "mwi.db"}`, ou par l'une de ces erreurs, et l'interface affiche alors l'icône d'erreur à côté du champ :

| Réponse | Sens |
|---|---|
| 400 | Désignation absente ou invalide (nom trop long, par exemple), ou extension autre que `.db` et `.sqlite`. |
| 403 | Fichier hors de `DATA_ROOT`, dans un sous-dossier, ou lien qui en sort. |
| 404 | Aucun fichier de ce nom dans `DATA_ROOT`, ou un lien qui boucle sur lui-même. |
| 422 | Le fichier n'est pas une base du moteur lisible : le contrôle d'intégrité le refuse, son schéma est mal formé, ou les tables `land` et `expression` manquent. |
| 503 | Un autre programme tient la base : réessayer dans un instant. |
| 500 | `DATA_ROOT` n'existe pas, ou la base ne s'ouvre pas. |

Le navigateur garde une seule désignation, la dernière saisie, commune à tous ses onglets (`localStorage`) : chaque chargement de la page la reprend pour se reconnecter, et le bouton Download télécharge la base qu'elle désigne, quel que soit l'onglet. Si elle désigne une base hors de `DATA_ROOT`, l'icône d'erreur s'affiche à chaque chargement, jusqu'à ce qu'une nouvelle désignation soit saisie.

**Une base par requête.** Une fois la connexion acceptée, l'interface joint à chaque requête de l'onglet l'en-tête `X-MWI-Database`, qui porte le nom de fichier que le serveur a rendu (`mwi.db`). Ce nom part encodé comme un composant d'URL (`été.db` devient `%C3%A9t%C3%A9.db`), car un nom hors ASCII ne passe pas tel quel dans un en-tête HTTP ; le serveur le décode, et répond par une erreur 400 à un encodage mal formé. Sans cet en-tête, une route de données répond par une erreur 400. La sélection d'un onglet ne vaut que pour lui, jusqu'à son rechargement : deux onglets connectés à deux bases écrivent chacun dans la sienne. Au rechargement, un onglet reprend la désignation commune du navigateur, celle de la dernière saisie, faite peut-être dans un autre onglet. Quand deux connexions sont demandées coup sur coup, seule la dernière désigne la base, même si la réponse de la première arrive après.

**Première ouverture.** Le serveur ouvre une base à la première requête qui la désigne, la contrôle (`PRAGMA quick_check`, qui lit toute la base : la première connexion à une grosse base prend un moment), puis garde sa connexion ouverte pour toutes les requêtes qui désignent ce fichier, sous quelque nom que ce soit. Il n'écrit jamais dans le schéma d'une base. Trois règles en découlent :

* **Remplacez le fichier d'une base par un renommage, quand personne n'y travaille** (restauration d'une sauvegarde, nouvelle version, copie faite par le moteur) : copiez la nouvelle version à côté, dans `DATA_ROOT`, puis renommez-la sous le nom de la base. À la requête suivante, le serveur constate que le fichier a changé et ouvre le nouveau ; l'ancienne connexion se ferme dès que les requêtes qui la tenaient ont répondu, que leur client soit resté ou parti. Une requête reçue s'exécute en effet jusqu'au bout même si son client part : une écriture dont l'onglet a été fermé entre-temps est faite, seule sa réponse se perd. Une écriture en cours au moment du renommage porte sur l'ancien fichier : SQLite l'y refuse, ou elle s'y fait juste avant et disparaît avec lui. Dans les deux cas elle est perdue. Une écriture d'annotation faite en transaction le dit : elle relit l'identité du fichier avant et après sa validation et, s'il a été remplacé entre-temps, répond par une erreur 500, sa transaction annulée, ou validée dans l'ancien fichier et perdue avec lui. La suppression d'un contenu tagué, faite sans transaction, peut encore répondre `true` pour une suppression perdue, sur une base en mode WAL. Une copie écrite par-dessus le fichier lui-même garde la connexion sur un fichier en cours d'écriture : arrêtez alors le serveur avant de copier.
* **À l'arrêt de `node server/src/start.js`** (signaux `SIGTERM` et `SIGINT`, Ctrl+C par exemple), le serveur cesse d'accepter des connexions et laisse finir les requêtes en cours, y compris celles dont le client est parti ; il ne ferme jamais une base sous l'une d'elles. Il sort au plus 8 secondes après le signal : avec le code 0 si toutes ont répondu et que les instructions SQL qu'elles ont mises en file se sont achevées, avec succès ou en erreur, sinon par un arrêt forcé (`SIGKILL`, que le shell rapporte comme le statut 137), après avoir écrit au journal le nombre de bases encore tenues par une requête. Ce nombre ne compte ni une requête qui ne tient aucune base, un envoi par exemple, ni une instruction SQL encore en file après la réponse de sa requête : il peut valoir 0 alors que l'arrêt forcé coupe une requête. Les écritures d'annotation faites en transaction n'en laissent aucune : chacune ne répond qu'après la validation ou l'annulation de sa transaction, sa connexion fermée. Un second signal l'arrête sur-le-champ. Ces 8 secondes valent tant que le serveur n'est pas figé, ce que peut faire la suppression d'un contenu tagué sous un verrou (voir le paragraphe Base occupée, plus bas). Un signal reçu pendant le gel n'est traité qu'au dégel, et les 8 secondes ne courent qu'à partir de là ; un second signal reçu pendant le même gel est perdu. Dans l'image de production, `node` est lancé directement, sous le processus d'init que posent les fichiers Compose (`init: true`), qui lui transmet le signal de `docker stop` ; celui-ci attend 10 secondes avant son propre arrêt forcé. Ce comportement est vérifié pour `node server/src/start.js` lancé hors Docker ; sous Docker, il repose sur ce processus d'init. Dans l'image de développement, le serveur passe par yarn, concurrently et nodemon (`yarn standalone`) : nodemon reste en vie quand le processus qu'il a lancé s'arrête, et cet arrêt propre n'y est pas garanti.
* Le serveur ne reconstruit plus l'index `idx_media_dimensions` à la connexion. Une base dont un index a une racine invalide (erreur SQLite `invalid rootpage`) reçoit une erreur 422 : faites reconstruire l'index par le moteur, MyWebIntelligencePython, sur la base elle-même, après une sauvegarde et serveur arrêté, puis reconnectez-la.

**Base occupée.** Une écriture sur une base qu'un autre programme tient verrouillée attend un peu plus de `DB_BUSY_TIMEOUT_MS` millisecondes (5000 par défaut), puis le serveur répond par une erreur 503, sans avoir rien écrit. Chaque écriture d'annotation, sauf la suppression d'un contenu tagué, se fait dans une transaction, sur une connexion ouverte pour elle (voir [Écritures d'annotation](#écritures-dannotation)). Les transactions d'une même base passent une à une, dans l'ordre où elles arrivent au serveur : sous un verrou qui dure, chacune l'attend jusqu'au délai à son tour, et la n-ième en file répond au plus tard après environ n fois ce délai. Elles attendent sans figer le serveur : les requêtes sur les autres bases, et les lectures que le verrou permet, continuent de répondre. Un refus qui ne tient qu'au corps de la requête (paramètre absent ou mal formé, arbre de tags mal formé) part sans attendre ; un refus qui demande de lire la base (tag ou expression inconnus, lands différents, arbre périmé, nom ou couleur d'un tag) ne vient qu'une fois le verrou obtenu, et sous un verrou qui dure la réponse est 503. La suppression d'un contenu tagué (`POST /api/deleteTaggedContent`), faite sur la connexion partagée de la base, attend en revanche le verrou en tenant cette connexion, que le verrou soit tenu par un autre programme ou par une transaction du serveur lui-même, une écriture de tags par exemple : si une lecture ou une autre suppression de ce genre demande la connexion pendant cette attente, le serveur entier se fige, toutes ses requêtes attendant, sur cette base, sur les autres et sur les routes qui n'en touchent aucune, jusqu'à peu après que le verrou est rendu ; s'il ne l'est pas, un peu plus de `DB_BUSY_TIMEOUT_MS` pour chaque suppression qui attend ainsi, et chacune répond 503. Aucun job de l'API ni aucune commande du moteur ne doit donc tourner sur une base pendant une séance d'annotation.

**Suppressions et connexion en POST.** `/api/deleteExpression`, `/api/deleteTag`, `/api/deleteTaggedContent` et `/api/connect` ne répondent qu'en POST, identifiants dans le corps : `{"id": 12}` pour `/api/deleteTaggedContent`, `{"id": 12, "name": "Méthode"}` pour `/api/deleteTag`, `{"id": 12}` ou `{"id": [12, 13]}` pour `/api/deleteExpression`. Une adresse lue en base, celle d'une image par exemple, ne peut plus déclencher une suppression ni une connexion. Un GET sur ces chemins répond par une erreur 404. Un identifiant est un entier strictement positif, en nombre ou en chaîne de chiffres ; toute autre valeur (`0`, `1.5`, `"1abc"`, tableau vide, tableau pour `/api/deleteTag` et `/api/deleteTaggedContent`) reçoit une erreur 400, et rien n'est supprimé.

**Filtres des lectures.** `GET /api/land`, `/api/expressions`, `/api/prev` et `/api/next` lisent `minRelevance`, un nombre en notation décimale (0 par défaut), et `maxDepth`, un entier positif ou nul (3 par défaut ; `0` ne garde que les expressions de profondeur 0) ; `/api/expressions` lit aussi `offset`, un entier positif ou nul (0 par défaut), et `limit`, un entier strictement positif (50 par défaut). Un paramètre absent prend sa valeur par défaut ; présent sous une autre forme (`abc`, valeur vide, `1.5` pour un entier, `-1`, `limit=0`, paramètre répété), il reçoit une erreur 400 qui le nomme. `GET /api/land` rend aussi les bornes du land, `minRelevance`, `maxRelevance`, `minDepth` et `maxDepth`, calculées sur ses expressions de statut 200 sans tenir compte des filtres (`null` quand il n'en a aucune) : l'interface en tire l'étendue de ses curseurs.

**Tri des lectures.** `GET /api/expressions`, `/api/prev` et `/api/next` lisent `sortColumn`, l'un des identifiants `id` (par défaut), `title`, `domain`, `relevance` et `tags` (nombre de contenus tagués de l'expression), et `sortOrder`, `1` pour l'ordre croissant, `0` ou `-1` pour l'ordre décroissant (par défaut) ; deux expressions de même valeur se départagent par leur identifiant, dans le même sens. Toute autre valeur (une expression SQL comme `e.id`, valeur vide, paramètre répété, `1abc`) reçoit une erreur 400 qui nomme le paramètre.

**Mise en service.** Mettez à jour le serveur et l'interface ensemble, puis faites recharger la page à chaque annotateur : une interface restée en cache appelle encore ces routes en GET (404), n'envoie pas l'en-tête de base (400) et trie par les anciens identifiants (400). Elle supprime aussi un tag en renvoyant l'arbre sans lui, ce que le serveur refuse désormais (409, rien n'est supprimé), sa corbeille des médias reçoit une erreur 404, et le texte qu'elle laisse modifier dans un extrait n'est plus enregistré. Après la connexion du compte, un geste refusé s'affiche dans un bandeau en haut de la page : son statut, le message du serveur et, pour une erreur de la base, sa référence (`request_id`).

### Écritures d'annotation

Les routes qui écrivent les annotations d'une base, texte lisible, tags et contenus tagués, ne répondent qu'une fois l'écriture faite, et disent ce qu'elles ont fait. Toutes, sauf `POST /api/deleteTaggedContent`, travaillent dans une transaction, sur une connexion ouverte pour elle : la réponse part après la validation, et une erreur annule tout ce que la requête avait écrit. Elles sont ouvertes au rôle `user`, sauf la suppression d'expressions, réservée au rôle `admin`. Sous le verrou d'un autre programme, chacune l'attend, son tour venu, un peu plus de `DB_BUSY_TIMEOUT_MS`, puis répond par une erreur 503 sans avoir rien écrit (voir le paragraphe Base occupée, sous [Connexion à une base](#connexion-à-une-base)). Un refus répond en JSON, `{"error": "…"}` ; une erreur que la base renvoie pendant l'écriture, 503 ou 500, porte aussi un `request_id` (voir [Sécurité du serveur](#sécurité-du-serveur)). Chaque route répond aussi par une erreur 400 à un paramètre absent ou non numérique. `POST /api/deleteExpression`, `POST /api/deleteTag` et `POST /api/deleteTaggedContent` n'acceptent que des identifiants entiers strictement positifs ; les autres routes lisent un identifiant, ou une borne d'extrait, comme un entier depuis son début (« 12abc » vaut 12, « 17.9 » vaut 17, `[1]` vaut 1). Les identifiants des nœuds d'un arbre de tags suivent les règles de `POST /api/tags`, plus bas.

| Route | Corps | Réponse | Autres refus |
|---|---|---|---|
| `POST /api/deleteExpression` | `{"id": 12}` ou `{"id": [12, 13]}`, et `"dryRun": true` pour le seul décompte | `{"deleted": 2, "taggedContentDeleted": 5}` | 404 (aucune expression), 409 (cascades absentes) |
| `POST /api/tags` | `{"landId": 1, "tags": […]}`, l'arbre entier du land | `true` | 400 (règle enfreinte, avec `errors`), 409 (arbre périmé, avec `missing` et `unknown`) |
| `POST /api/deleteTag` | `{"id": 4, "name": "Méthode"}`, et `"dryRun": true` pour le seul décompte | `{"deletedTags": 3, "deletedTaggedContent": 7}` | 404 (tag inconnu), 409 (autre nom enregistré, cascades absentes) |
| `POST /api/updateTag` | `{"id": 4, "name": "Méthode", "color": "#007bff"}` | `true` | 400 (règle enfreinte, avec `errors`), 404 (tag inconnu) |
| `POST /api/tagContent` | `{"tagId": 4, "expressionId": 12, "text": "…", "start": 120, "end": 168}` | 201, `{"id": 31, "message": "Tagged content created successfully"}` | 400 (texte vide, bornes négatives ou inversées, lands différents), 404 (tag ou expression inconnus) |
| `POST /api/updateTagContent` | `{"contentId": 31, "tagId": 5}` | `true` | 400 (tag d'un autre land), 404 (extrait ou tag inconnus) |
| `POST /api/readable` | `{"id": 12, "content": "…"}` | `{"saved": true, "relevanceStale": true, "unmatchedTaggedContent": [31]}` | 400 (contenu qui n'est pas une chaîne), 404 (expression inconnue) |
| `POST /api/deleteTaggedContent` | `{"id": 31}` | `true` | 404 (extrait inconnu) |

* **Suppression d'expressions.** Le serveur contrôle d'abord que les clés de `taggedcontent`, `media` et `expressionlink` vers `expression` sont déclarées `ON DELETE CASCADE` : s'il en manque une, il répond par une erreur 409 et ne supprime rien. Il supprime ensuite les expressions par un seul `DELETE`, et les lignes qu'une clause `ON DELETE CASCADE` du schéma rattache à une expression (contenus tagués, médias, liens entre expressions, paragraphes…) partent avec elle ; une ligne de `searchresultlog` qui désigne une expression supprimée reste, son `expression_id` passant à NULL par la clause `ON DELETE SET NULL` du schéma du moteur. Il contrôle enfin qu'aucune ligne de ces trois tables ne désigne plus une expression supprimée ; sinon il annule tout et répond par une erreur 500. La réponse compte les expressions trouvées, un identifiant inconnu parmi d'autres étant ignoré, et leurs contenus tagués ; médias et liens ne sont pas comptés. Avec `"dryRun": true`, le serveur fait les mêmes contrôles préalables et le même décompte, et ne supprime rien. La suppression réelle peut pourtant répondre par une erreur 500, sans rien supprimer, là où le décompte de la même liste a répondu 200 : quand une ligne d'une autre table que ces trois désigne l'une des expressions par une clé qui en interdit la suppression, sans clause `ON DELETE` ou en `ON DELETE NO ACTION` ou `ON DELETE RESTRICT`, ce que le schéma du moteur ne porte pas (SQLite refuse alors le `DELETE`), ou quand une requête dépasse la limite de variables de SQLite, 32766 sous le `sqlite3` du dépôt : la vérification de `expressionlink` passant chaque identifiant deux fois, la suppression réelle échoue à partir de 16384 identifiants, doublons compris, et le décompte à partir de 32767 seulement. Une liste dont le corps JSON dépasse 102400 octets (limite par défaut de `express.json()`, que le serveur garde) reçoit une erreur 413 avant toute requête SQL, décompte compris : en JSON compact, les identifiants distincts 1 à n l'atteignent à partir de 18915 identifiants pour le décompte et de 18917 pour la suppression, des identifiants de six chiffres à partir de 14626 et de 14628 ; une liste sans doublon reçoit donc l'erreur 413 avant d'atteindre la limite de variables du décompte, et celle de la suppression aussi quand ses identifiants ont six chiffres ou plus. Un `dryRun` qui n'est pas un booléen reçoit une erreur 400, pour qu'un décompte mal formé ne soit jamais lu comme une suppression.
* **Arbre des tags (`POST /api/tags`).** L'interface envoie l'arbre entier du land à chaque création, renommage ou déplacement d'un tag : chaque nœud porte `id`, `name`, `color` et `children`, et un nœud sans `id` (absent ou `null`) est un tag à créer. Les règles de structure se contrôlent avant la transaction, sans attendre le verrou : l'arbre et les `children` d'un nœud sont des listes, chaque nœud est un objet, un identifiant ne figure qu'une fois, et aucun tag ne descend au-delà du 1000e niveau. Les règles de champ se contrôlent dans la transaction : un nom porte au moins un caractère autre qu'un blanc ; une couleur s'écrit `#RRGGBB`, chiffres hexadécimaux en majuscules ou en minuscules, et s'enregistre telle qu'elle est reçue. Un nom ou une couleur égal à la valeur enregistrée du tag de même identifiant passe sans contrôle, pour qu'un tag laissé invalide par une version antérieure se répare un champ à la fois. Un arbre qui enfreint une règle reçoit une erreur 400, et rien n'est écrit : `errors` donne les vingt premières erreurs dans l'ordre de l'arbre, chacune avec le chemin d'index du nœud et la règle (`{"path": [0, 2], "rule": "name"}` désigne le troisième enfant du premier tag ; les règles s'appellent `tag`, `name`, `color`, `duplicate-id`, `children` et `depth`). Les règles de champ ne se contrôlent qu'une fois la structure valide : un arbre qui enfreint des règles des deux sortes ne reçoit d'abord que ses erreurs de structure. L'arbre doit ensuite porter exactement les identifiants des tags du land : un tag absent de l'arbre n'est jamais supprimé, et un identifiant étranger au land n'est ni créé ni modifié. Sinon le serveur répond par une erreur 409 et n'écrit rien ; `missing` liste les tags du land absents de l'arbre, `unknown` les identifiants étrangers. C'est le cas d'un arbre périmé, affiché avant qu'un autre onglet ne crée ou ne supprime un tag : l'interface recharge alors l'arbre du serveur, et le geste est à refaire. Les nœuds s'écrivent dans l'ordre de l'arbre, un tag avant ses enfants, qui prennent son identifiant pour parent, et aucune ligne n'est supprimée : un tag se supprime par `POST /api/deleteTag`. Limite : un arbre périmé qui porte les mêmes identifiants réécrit encore les noms, couleurs, parents et rangs qu'il montre. `GET /api/tags` rend au premier niveau les tags du land qu'aucune racine n'atteint (parent absent, parent dans un autre land, cycle) : l'arbre que l'interface renvoie les porte tous, et son enregistrement leur donne le parent qu'il montre.
* **Suppression d'un tag (`POST /api/deleteTag`).** Le tag, ses sous-tags à toute profondeur et leurs contenus tagués partent par un seul `DELETE` et par les cascades de `tag.parent_id` et de `taggedcontent.tag_id`. Le serveur contrôle ces cascades d'abord (erreur 409 sans elles, rien n'est supprimé), puis, après le `DELETE`, qu'il ne reste rien du sous-arbre (sinon il annule tout, erreur 500). Le nom est exigé et comparé tel quel au nom enregistré : l'identifiant d'un tag supprimé peut être repris par un tag créé ensuite, et un nom qui diffère, signe d'un arbre périmé, fait refuser le décompte comme la suppression (erreur 409). La réponse compte les tags du sous-arbre, le tag désigné compris, et leurs contenus tagués ; avec `"dryRun": true`, elle est la même et rien n'est supprimé. Un identifiant qui n'est pas un entier strictement positif, un tableau compris, un nom qui n'est pas une chaîne et un `dryRun` qui n'est pas un booléen reçoivent une erreur 400.
* **Nom et couleur d'un tag (`POST /api/updateTag`).** Un tag inconnu reçoit une erreur 404. Sinon, seul un champ qui change passe par les règles de champ de l'arbre, et un champ qui change sans les suivre fait refuser l'écriture (erreur 400, avec `errors`).
* **Pose d'un extrait (`POST /api/tagContent`).** Le texte est une chaîne non vide ; les bornes sont numériques, ni négatives ni inversées, `start` égal à `end` étant admis. Le tag et l'expression doivent exister et appartenir au même land. Les bornes reçues sont indicatives, en indices de chaîne JavaScript (unités UTF-16) : la position enregistrée est l'intervalle reçu s'il redonne le texte dans le texte lisible enregistré de l'expression, sinon la seule occurrence du texte dans ce texte, sinon le marqueur `-1` et `-1`. Elle se cherche dans le texte enregistré, et non dans celui qu'affiche l'interface : un extrait choisi dans un texte modifié et pas encore enregistré peut ne pas s'y retrouver. En mode lecture, l'interface envoie les bornes de la première occurrence, dans le markdown de la fiche, du texte sélectionné dans son rendu (0 et 0 s'il ne s'y trouve pas tel quel) : pour un texte répété, la position enregistrée peut désigner une autre occurrence que celle choisie. Le texte de l'extrait s'enregistre tel qu'il est reçu, sauf une demi-paire de substitution isolée (la moitié d'un émoji, par exemple), qui devient le caractère de remplacement U+FFFD : la position enregistrée peut alors ne pas redonner le texte.
* **Tag d'un extrait (`POST /api/updateTagContent`).** Seul le tag change. Le texte reste la copie de l'extrait : un `text` reçu n'est pas lu, et corriger un extrait, c'est le supprimer puis le reposer. Le nouveau tag doit appartenir au land de l'expression de l'extrait.
* **Texte lisible (`POST /api/readable`).** `content` est une chaîne, vide permise ; toute autre valeur reçoit une erreur 400, et le texte enregistré ne change pas. `readable_at` s'écrit sous la forme qu'écrit le moteur, `AAAA-MM-JJ HH:MM:SS.ffffff`, les trois derniers chiffres valant 0, à l'heure locale du serveur : un serveur et un moteur réglés sur deux fuseaux écrivent des dates qui ne se comparent pas, et les fichiers Compose de ce dépôt ne fixent aucun fuseau (variable `TZ`). Les extraits de l'expression se recalent ensuite sur le nouveau texte : chacun garde ses bornes si elles y redonnent encore son texte, sinon prend la seule occurrence de son texte, sinon le marqueur `-1` et `-1`. Seules les bornes qui changent s'écrivent, jamais le texte ni le tag d'un extrait. `relevanceStale` rappelle que la pertinence de l'expression n'est pas recalculée (voir plus bas), et `unmatchedTaggedContent` liste les identifiants des extraits de l'expression restés sans position, ceux qui l'étaient déjà compris.
* **Suppression d'un extrait (`POST /api/deleteTaggedContent`).** Une seule instruction, hors transaction, sur la connexion partagée de la base ; la réponse part après la suppression. Un identifiant qui n'est pas un entier strictement positif, un tableau compris, reçoit une erreur 400.
* **Médias.** La suppression d'un média n'existe plus : `POST /api/deleteMedia` répond par une erreur 404, comme tout chemin inconnu sous `/api`, et le serveur ne retire plus un média qu'avec son expression. Le carrousel des images d'une expression n'a plus de corbeille.

**Positions des extraits.** `from_char` et `to_char` comptent en points de code, fin exclue, l'unité du moteur et de SQLite : un caractère hors du plan multilingue de base, comme un émoji simple, compte pour un, là où JavaScript compte deux unités, et un émoji composé (drapeau, séquence de plusieurs émojis) compte autant de points de code qu'il en assemble. Le marqueur `-1` et `-1` dit qu'un extrait n'a pas de position connue : son texte ne se retrouve pas dans le texte lisible, ou s'y trouve plusieurs fois sans que les bornes reçues désignent l'une des occurrences. Les extraits posés avant cette version gardent leurs positions, qui peuvent ne pas redonner leur texte, jusqu'au prochain enregistrement du texte lisible de leur expression, qui les recale. L'analyse des extraits se fait donc sur `text`, la copie de l'extrait, et non sur les positions, qui ne servent qu'à le situer dans le texte lisible.

**Pertinence.** Le serveur ne recalcule pas la pertinence d'une expression dont le texte lisible change, alors que le moteur la calcule sur ce texte : elle se recalcule par la commande `land consolidate` du moteur, MyWebIntelligencePython, que l'utilisateur lance lui-même sur la base, hors séance d'annotation (voir le paragraphe Base occupée, plus haut). D'ici là, les filtres et le tri par pertinence lisent l'ancienne valeur.

**Dans l'interface.**

* La suppression d'une expression, depuis sa fiche ou depuis la liste, demande d'abord le décompte au serveur et l'écrit dans la confirmation (« This deletes 2 expression(s) and 5 tagged content(s). ») ; un décompte en échec annule le geste, et un décompte reçu après que la vue a changé (expression quittée, autre land ouvert), ou quand l'onglet ne désigne plus la base du geste, même pour une expression ou un land de même identifiant, l'abandonne, sans confirmation ni suppression. Un retour à la base du geste pendant le décompte ne l'abandonne pas ; la connexion ferme toutefois la fiche et ouvre le premier land, et le geste est abandonné si la vue n'est pas revenue à son expression (fiche) ou à son land (liste).
* La suppression d'un tag demande de même le décompte au serveur et l'écrit dans la confirmation (« Delete tag "Méthode" and its 2 subtags? 7 tagged contents will be deleted. ») ; un décompte en échec annule le geste, un décompte reçu quand l'onglet ne désigne plus la base du geste l'abandonne, sans confirmation ni suppression (un retour à cette base pendant le décompte ne l'abandonne pas), et un refus 404 ou 409 recharge l'arbre. Un tag que le serveur n'a pas encore enregistré n'est pas supprimé : l'arbre se recharge.
* Un enregistrement de l'arbre refusé par le serveur, 409 compris, recharge l'arbre du serveur.
* La fenêtre d'édition d'un extrait montre son texte en lecture seule et n'enregistre que son tag.
* Après l'enregistrement d'un texte lisible, un avis sous la barre d'outils dit que la pertinence attend `land consolidate` et combien d'extraits ne se retrouvent plus dans le texte ; il s'efface quand une autre expression s'ouvre.

### Envoi et téléchargement d'une base

Les boutons Upload et Download de l'interface appellent deux routes réservées au rôle `admin` : un compte `user` reçoit une erreur 403. Le téléchargement désigne la base comme la connexion, par la dernière désignation saisie : son nom de fichier (`mwi.db`) ou son chemin absolu directement sous `DATA_ROOT` (`/data/mwi.db`), en `.db` ou en `.sqlite`. Une base connectée par son seul nom se télécharge donc, comme celle qu'un envoi vient de connecter. Le téléchargement en a aussi les refus (voir [Connexion à une base](#connexion-à-une-base)) : erreur 400 pour une désignation absente ou invalide ou une autre extension, 403 pour un fichier hors de `DATA_ROOT`, dans un sous-dossier ou au bout d'un lien qui en sort, 404 pour un fichier absent, 500 quand `DATA_ROOT` n'existe pas.

Un seul serveur doit utiliser un `DATA_ROOT` donné : la limite des téléchargements et le ménage décrits plus bas ne valent que pour le serveur qui les applique.

**Envoi.** Le fichier porte l'extension `.db`, et seulement elle : un autre fichier, `.sqlite` compris, reçoit une erreur 400 (« Seuls les fichiers .db sont autorisés »). Une base `.sqlite` déjà placée dans `DATA_ROOT` se connecte et se télécharge toujours. L'envoi répond `{"success": true, "filename": "mwi.db", "size": 1048576}` : le nom que le fichier a reçu dans `DATA_ROOT` et sa taille en octets, sans aucun chemin du serveur ; l'interface connecte ensuite la base par ce nom. Le contenu du fichier n'est pas contrôlé à l'envoi : un fichier `.db` qui n'est pas une base SQLite est rangé dans `DATA_ROOT` et l'envoi réussit, puis la connexion que l'interface enchaîne et le téléchargement le refusent par une erreur 422 ; il reste sur le disque. Le serveur répond par une erreur 400 quand son nom commence par un point, contient un guillemet double ou un caractère invisible (caractère de contrôle, saut de ligne, espace sans chasse, marque d'inversion du sens d'écriture, séparateur de ligne ou de paragraphe), n'a que des espaces avant son extension, ou dépasse 200 octets en UTF-8. Quand le nom arrive avec un chemin (`dossier/base.db`), le formulaire n'en garde que la fin (`base.db`). La taille est limitée par `MAX_UPLOAD_SIZE_MB` (1100 Mo par défaut) : un fichier de cette taille exactement est accepté ; au-delà, le serveur répond par une erreur 413 et ne garde rien du fichier. L'interface refuse d'elle-même, avant tout envoi, un fichier qui n'est pas en `.db`, puis un fichier de plus de 1100 Mo, le défaut du serveur, en nommant ce seuil ; elle ne lit pas `MAX_UPLOAD_SIZE_MB` : un seuil plus bas posé sur le serveur se constate par l'erreur 413, et un seuil plus haut reste borné à 1100 Mo par l'interface. Le fichier s'écrit d'abord sous un nom temporaire (`.upload-….part`) dans `DATA_ROOT`, et ne prend son nom qu'une fois reçu en entier. Si ce nom est déjà pris, le fichier présent n'est pas écrasé : le nouveau reçoit un suffixe d'horodatage. Le fichier téléchargé porte, lui, le nom de la base sans son extension, suivi d'un tiret bas, de la date et de l'heure UTC de la demande, puis de `.db`, quelle que soit l'extension de la base : `mwi.db` se télécharge sous le nom `mwi_2026-12-09T14-19-27.db`, `corpus.sqlite` sous le nom `corpus_2026-12-09T14-19-27.db`.

**Téléchargement.** Le serveur n'envoie pas le fichier de la base tel quel : il en fait d'abord un instantané, par une copie de ses pages (API de sauvegarde de SQLite), qui porte aussi les écritures récentes encore rangées dans le fichier `-wal`. Le fichier de la base d'origine n'est pas modifié ; pour une base en mode WAL, SQLite peut seulement créer à côté de lui ses fichiers `-wal` et `-shm`. La copie reçue se suffit à elle-même : aucun fichier `-wal` ne l'accompagne. La copie ne relit pas le contenu des pages : elle rend la base telle qu'elle est.

L'instantané s'écrit dans `DATA_ROOT/.snapshots`, qui doit donc être inscriptible, et y occupe, le temps de l'envoi, la taille de la base et de son fichier `-wal`. Il faut cet espace pour chaque téléchargement en cours, et le serveur en sert deux à la fois au plus : gardez libre deux fois la taille de votre plus grosse base. L'instantané est supprimé à la fin de l'envoi, et aussi quand l'envoi échoue ou que le navigateur coupe. Un client qui ne lit plus rien pendant `DOWNLOAD_IDLE_TIMEOUT_S` secondes (120 par défaut) est déconnecté, au plus tard au bout du double de ce délai. Un téléchargement n'a en revanche pas de durée maximale, une base de plusieurs gigaoctets sur une liaison lente restant un usage légitime : deux téléchargements, même lents, occupent les deux places tant qu'ils durent, et tout autre téléchargement reçoit une erreur 503 pendant ce temps.

Quand le serveur ne peut pas servir la base, sa réponse dit pourquoi :

| Réponse | Sens |
|---|---|
| 422 | Le fichier n'est pas une base SQLite lisible : son en-tête manque ou est abîmé, ou le fichier est coupé. Le serveur ne le supprime pas : il reste sur le disque. |
| 503 | Réessayer plus tard. Soit un autre programme tient la base (nouvel essai après 5 secondes), soit deux téléchargements sont déjà en cours (après 30 secondes), soit le dossier de données n'est pas inscriptible, ce que seul l'administrateur peut corriger. |
| 507 | L'espace libre de `DATA_ROOT` ne suffit pas à la copie. Rien n'est écrit. |

Un arrêt du serveur pendant un transfert peut laisser un envoi partiel (`.upload-….part`) ou un instantané. Ces restes partent au transfert suivant, une heure après leur dernière écriture.

### Construire l'interface

```bash
yarn --cwd client build
```

Vite construit l'interface dans `client/build`, que le serveur sert quand `NODE_ENV` vaut `production`, et y copie `client/public` tel quel ; l'image de production lance la même commande. Le build vise les navigateurs de la base de référence de Vite : Chrome et Edge 111, Firefox 114, Safari 16.4 sur macOS et iOS, et leurs versions suivantes. La page construite ne porte aucun script en ligne, ce qu'exige la politique de contenu du serveur (voir [Sécurité du serveur](#sécurité-du-serveur)).

### Lancer les tests

Une seule commande lance les tests du serveur puis, s'ils passent, ceux de l'interface :

```bash
yarn test
```

Les tests du serveur utilisent le lanceur de tests intégré à Node.js (version 20 ou suivante), sans dépendance supplémentaire. Ils travaillent sur des bases temporaires, créées dans le dossier temporaire du système, et démarrent le serveur sur l'adresse locale `127.0.0.1`. Deux fichiers, `server/test/launch.test.js` et `server/test/login-input.test.js`, lancent le vrai point d'entrée par `node`, sur `127.0.0.1` et sur un port que le système choisit (`PORT=0`) ; `launch.test.js` le lance aussi une fois sur l'adresse `::1`. `server/test/accounts.test.js` lance la commande des comptes par `node`, sur une base des comptes temporaire. `server/test/deploy-files.test.js` lit les Dockerfiles, les fichiers Compose et le workflow d'intégration continue, sans rien construire ni lancer.

Les tests de l'interface (vitest, dans un environnement jsdom) se lancent aussi seuls, suivis au besoin d'un motif de chemin (`src/app`, par exemple) :

```bash
yarn --cwd client test
```

Le script lance `vitest run`, qui s'arrête après un passage ; `vitest` seul, lancé dans un terminal, attendrait des modifications. Ces tests simulent le client HTTP : ils n'ouvrent ni base ni port. Ils tournent sous Node.js 20, celui des images, comme sous Node.js 26.

Le workflow `.github/workflows/ci.yml` refait ces étapes sous Node.js 20 et 26, à chaque envoi sur `update2025` et à chaque demande de fusion : installation figée (`--frozen-lockfile`) de `client/yarn.lock`, puis de `yarn.lock`, build de l'interface, puis `yarn test`. Le build passe avant les tests : ceux de la page que le serveur envoie en production ne la comparent à la page construite, et n'y cherchent un script en ligne, qu'avec `client/build` ; sans lui, ils attendent une 404.

## Authentification : Votre Compte Administrateur Initial

Au tout premier lancement, par Docker, `yarn standalone` ou `yarn server`, `node server/src/initAdmin.js` crée le compte `admin`, de rôle `admin`, si la base des comptes n'en a pas encore ; `yarn start` ne lance que le serveur. Son adresse e-mail est celle de `ADMIN_EMAIL` (`admin@mywebclient.local` par défaut). Un compte `admin` déjà présent n'est jamais modifié : `ADMIN_PASSWORD` ne sert qu'à sa création.

**Le mot de passe du compte `admin`.**

* **Fourni**, par `ADMIN_PASSWORD` ou en argument de `initAdmin.js` : il n'est jamais affiché. C'est la seule voie quand `NODE_ENV` vaut `production`, donc avec l'image de production : sans lui, la création s'arrête sur une erreur qui nomme `ADMIN_PASSWORD` (code de sortie 1).
* **Généré**, hors production et quand `ADMIN_PASSWORD` est vide : un mot de passe aléatoire s'affiche une seule fois, sur la sortie d'erreur, dans la ligne `Mot de passe admin généré, affiché cette seule fois : …`. Il n'est écrit nulle part ailleurs : notez-le aussitôt. Avec Docker Compose, il se lit dans le journal du conteneur (`docker compose logs mywebclient`) tant que ce journal est gardé.

Les versions précédentes écrivaient le mot de passe du compte `admin`, fourni ou généré, dans un fichier `admin_password.txt`, dans le dossier de lancement du serveur. Cette version ne lit ni n'écrit ce fichier : supprimez-le s'il existe encore, et changez le mot de passe qu'il porte s'il sert toujours (`yarn accounts passwd admin`).

Pour fournir le mot de passe :

*   **Avec Docker Compose :** ajoutez `ADMIN_PASSWORD=MonMotDePasseSecret` dans votre fichier `.env` (ou exportez la variable avant `docker compose up`).

*   **Depuis les sources :** définissez la variable avant de lancer la commande.
    Exemple (sur Linux/macOS) :
    ```bash
    ADMIN_PASSWORD=MonMotDePasseSecret yarn standalone
    ```
    Exemple (sur Windows avec PowerShell) :
    ```powershell
    $env:ADMIN_PASSWORD="MonMotDePasseSecret"; yarn standalone
    ```
    Ou passez-le directement au script qui crée le compte, puis lancez `yarn standalone` :
    ```bash
    node server/src/initAdmin.js MonMotDePasseSecret
    ```

**Mot de passe perdu.** L'interface n'offre pas de lien « mot de passe oublié » et le serveur n'envoie aucun e-mail : la récupération par e-mail n'existe plus. Un mot de passe se change sur le poste qui tient la base des comptes, par `yarn accounts passwd` (voir ci-dessous).

**Gérer les comptes.** La commande `yarn accounts`, ou `node server/src/accounts.js`, crée un compte, change son mot de passe ou lève son blocage, que le serveur tourne ou non :

```bash
yarn accounts create <nom> <e-mail> [--role user|admin]
yarn accounts passwd <nom>
yarn accounts unblock <nom>
```

* `create` crée un compte, de rôle `user` par défaut, ou `admin` avec `--role admin`. Un nom ou une adresse e-mail qui désigne déjà un compte, comme nom ou comme adresse, est refusé.
* `passwd` change le mot de passe d'un compte, désigné par son nom ou par son adresse e-mail, comme à la connexion.
* `unblock` lève le blocage d'un compte, échu ou non, et remet à zéro son compteur d'échecs.

Le mot de passe ne se donne jamais en argument, que la liste des processus montrerait : la commande lit la première ligne de son entrée standard. Dans un terminal, elle l'invite à le saisir, sans écho ; hors terminal, cette ligne arrive par un tube ou une redirection. Il compte 8 caractères au moins, dont une minuscule, une majuscule, un chiffre et un caractère autre (ponctuation, espace, lettre accentuée) ; un mot de passe plus faible est refusé, et rien n'est écrit. Il n'est jamais affiché.

La commande sort avec le code 0 quand l'opération est faite ; 1 quand elle est refusée, avec un message sur la sortie d'erreur (compte inconnu ou déjà présent, mot de passe trop faible, saisie interrompue par Ctrl+C, base des comptes inutilisable) ; 2 pour une commande mal formée, sans ouvrir la base. Elle travaille sur la base de `ADMIN_DB_PATH`, lue comme pour le serveur dans l'environnement ou dans le fichier `.env` (celui du dossier de lancement, ou celui que nomme `DOTENV_CONFIG_PATH`) : lancez-la depuis le dossier du serveur, ou avec la même variable. Avec Docker Compose, lancez-la dans le conteneur, qui fixe déjà `ADMIN_DB_PATH` : `docker compose -f docker-compose.prod.yml exec mywebclient node server/src/accounts.js passwd admin`.

Un mot de passe changé ne ferme pas les sessions déjà ouvertes : un jeton émis reste valable jusqu'à son expiration, sept jours au plus. Pour les fermer, changez `JWT_SECRET`.

**Connexion.** Un identifiant inconnu et un mot de passe faux reçoivent la même réponse, une erreur 401. Au cinquième mot de passe faux d'affilée, le compte est bloqué une heure (erreur 403) ; à l'échéance, son compteur d'échecs repart de zéro. Au-delà de 10 tentatives par minute depuis une même adresse (`AUTH_RATE_LIMIT_MAX` et `AUTH_RATE_LIMIT_WINDOW_MS`), le serveur répond par une erreur 429 jusqu'à la fin de la minute, sans lire la base des comptes. La déconnexion (`POST /api/auth/logout`, réponse 204) ne garde aucun état sur le serveur : un jeton reste valable jusqu'à son expiration, sept jours au plus ; pour fermer toutes les sessions, changez `JWT_SECRET` (voir les rôles, sous [Connexion à une base](#connexion-à-une-base)).

**La base des comptes.** Les comptes vivent dans `admin.db` : hors Docker, au chemin de `ADMIN_DB_PATH`, ou dans le dossier de lancement ; avec Docker Compose, à `/state/admin.db` dans le conteneur, sur le volume nommé `mywebclient_state` (`mywebclient_state_dev` pour `docker-compose.yml`). Le serveur MyWebAPI vérifie les jetons de ce serveur et lit ces mêmes comptes : sa variable `MWIAPI_ADMIN_DB_PATH` doit désigner ce fichier par son chemin absolu, celui de `ADMIN_DB_PATH` hors Docker. Le fichier d'un volume nommé n'a pas de chemin sur votre machine : une API lancée hors Docker ne le voit pas, et une API en conteneur doit monter le même volume, ce que ces fichiers Compose ne prévoient pas.

## Sécurité du serveur

* Le serveur n'écoute que sur `127.0.0.1` sans `HOST`, et les fichiers Compose ne publient leurs ports que sur `127.0.0.1`.
* Chaque réponse porte les en-têtes `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` et une politique de contenu (`Content-Security-Policy`) qui n'admet les scripts, les styles, les polices et les connexions que de l'origine du serveur, admet les images de toute origine et refuse tout objet comme toute mise en cadre de la page. Un script en ligne ne s'exécute pas : la page que construit Vite n'en porte aucun, par `yarn --cwd client build` comme dans l'image de production. Aucune réponse ne nomme Express.
* Une erreur de base de données répond par son libellé et un identifiant de requête (`request_id`), jamais par le message de SQLite : le journal du serveur garde ce message sous le même identifiant. Avec un jeton, tout chemin inconnu sous `/api` répond par une erreur 404 en JSON, quelle que soit la méthode ; sans jeton, par une erreur 401.
* L'interface n'injecte dans la page le texte lisible d'une expression, rendu de son markdown, qu'une fois assaini par DOMPurify, avec son profil HTML seul : ni script, ni attribut de gestionnaire d'événement (`onerror`, `onclick`…), ni URL `javascript:`, ni lien `data:`, ni SVG, ni MathML. Les cadres (`iframe`) et les objets (`object`, `embed`) disparaissent aussi, et une balise inconnue ne laisse que son texte. Titres, listes, liens, images, tableaux et mise en forme s'affichent tels quels, à deux détails près : un lien perd son attribut `target`, et un titre l'identifiant qui porterait le nom d'une propriété du document ou d'un formulaire (`images`, `title`, `method`…), ce qui rompt un lien interne vers lui. La sélection d'un extrait porte sur le texte que tient la fiche, enregistré ou non : en mode édition, sur son markdown, dans la zone d'édition ; en mode lecture, sur ce rendu assaini, et l'interface situe le texte choisi par sa première occurrence dans ce markdown (voir [Écritures d'annotation](#écritures-dannotation)).
* Un jeton n'est accepté que s'il est un jeton d'accès : un jeton dont le claim `typ` existe et vaut autre chose que `access`, un jeton de rafraîchissement de l'API par exemple, reçoit une erreur 401.

## Commandes Docker utiles

Depuis le dossier du projet. Le service des deux fichiers Compose s'appelle `mywebclient` ; pour l'image de production, ajoutez `-f docker-compose.prod.yml` après `docker compose`.

*   **Voir l'état du conteneur :**
    ```bash
    docker compose ps
    ```
*   **Arrêter le conteneur :**
    ```bash
    docker compose stop
    ```
*   **Redémarrer un conteneur arrêté :**
    ```bash
    docker compose start
    ```
*   **Voir les logs (messages) du conteneur, et suivre les suivants :**
    Si quelque chose ne va pas, les messages d'erreur sont souvent ici.
    ```bash
    docker compose logs -f mywebclient
    ```

C'est tout ! Vous devriez maintenant être capable d'installer et de lancer MyWebClient. N'hésitez pas à relire attentivement les étapes, surtout celle concernant le chemin vers vos données (`MWI_DATA_PATH`) car c'est une source fréquente de petits soucis au début.
