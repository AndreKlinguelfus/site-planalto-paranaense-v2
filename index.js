require('dotenv').config(); // Carrega as variáveis do ficheiro .env (MUITO IMPORTANTE ESTAR PRIMEIRO)

/* =======================================
 * JORNAL REGIONAL - O SERVIDOR (A Cozinha)
 * Ficheiro: index.js
 * ======================================= */

const express = require('express');
// const mysql = require('mysql2/promise'); // REMOVIDO
const pgSession = require('connect-pg-simple')
const { Pool } = require('pg');           // <-- ADICIONADO: Driver PostgreSQL
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const { JSDOM } = require('jsdom');
const DOMPurify = require('dompurify');
const cookieParser = require('cookie-parser');
const csrf = require('csurf');
const fs = require('fs'); // Necessário para criar diretório de upload

// Configuração do DOMPurify com JSDOM para o ambiente Node.js
const window = new JSDOM('').window;
const purify = DOMPurify(window);

/* =======================================
 * Secção 2: Configurações Iniciais
 * ======================================= */
const app = express();

// Configuração do Helmet com CSP ajustada para TinyMCE
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(), // Usa as diretivas padrão do Helmet
        "script-src": ["'self'", "cdn.tiny.cloud"], // Permite scripts do próprio site ('self') E do CDN do TinyMCE
        "style-src": ["'self'", "cdn.tiny.cloud", "fonts.googleapis.com", "'unsafe-inline'"], // Permite estilos do site, TinyMCE, Google Fonts e inline (necessário para alguns estilos do TinyMCE)
        // Permite fontes do Google Fonts
        "font-src": ["'self'", "fonts.gstatic.com"],
         // Permite imagens do próprio site e de qualquer fonte (pode ser restringido se necessário)
        "img-src": ["'self'", "data:", "*"],
      },
    },
    // Opcional mas recomendado: desativa um header que pode dar problemas com CDNs às vezes
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin"} // Permite carregar recursos cross-origin como as fontes/css
  })
);

const port = process.env.PORT || 3000;// Usa a porta do Render ou 3000 localmente

app.set('view engine', 'ejs');
app.set('views', './views');

// Servir ficheiros estáticos da pasta 'public'
app.use(express.static(path.join(__dirname, 'public')));

// Servir ficheiros do disco persistente (se configurado)
// IMPORTANTE: O caminho '/uploads' deve corresponder ao `image_url` no BD
if (process.env.UPLOAD_DIR) {
    app.use('/uploads', express.static(process.env.UPLOAD_DIR));
} else {
    // Fallback para servir localmente se UPLOAD_DIR não estiver definido
    app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));
}


app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Cria o store de sessão ligado ao pool do PostgreSQL
const sessionStore = new pgSession({
    pool : pool,                // Reutiliza o pool de conexão existente
    tableName : 'session'       // Nome da tabela que será criada no PG
    // Podes adicionar outras opções aqui, como ttl (tempo de vida da sessão)
});

app.use(session({
    store: sessionStore, // <-- USA O STORE DO POSTGRESQL
    secret: process.env.SESSION_SECRET || 'fallback-secret-muito-inseguro-trocar!',
    resave: false,
    saveUninitialized: true, // Mantém true ou false dependendo da tua necessidade
    cookie: {
        secure: process.env.NODE_ENV === 'production', // Mantém a configuração secure
        httpOnly: true, // Boa prática de segurança (evita acesso via JS no browser)
        maxAge: 1000 * 60 * 60 * 24 // Exemplo: sessão dura 1 dia (em milissegundos)
    }
}));

// Middlewares CSRF
app.use(cookieParser());
const csrfProtection = csrf({ cookie: true });
app.use(csrfProtection);
app.use((req, res, next) => {
    res.locals.csrfToken = req.csrfToken();
    next();
});

/* =======================================
 * Lista Mestra de Categorias (Atualizada)
 * ======================================= */
const categoriesList = [ 'Região', 'Gastronomia', 'Política', 'Esportes', 'Cultura', 'Opinião', 'Lazer', 'História', 'Eleições 2026'];
app.locals.categories = categoriesList;

/* =======================================
 * Configuração do Multer (Upload - COM VALIDAÇÃO e Disco Persistente)
 * ======================================= */
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        // Usa variável de ambiente para o caminho ou fallback para local
        const uploadPath = process.env.UPLOAD_DIR || path.join(__dirname, 'public/uploads/');
         // Garante que o diretório existe (importante para discos montados)
         fs.mkdirSync(uploadPath, { recursive: true });
        cb(null, uploadPath);
    },
    filename: (req, file, cb) => {
         const safeOriginalName = file.originalname.replace(/[^a-zA-Z0-9.]/g, '_');
         const uniqueName = Date.now() + '-' + safeOriginalName;
         cb(null, uniqueName);
    }
});
const imageFileFilter = (req, file, cb) => { /* ... (código do filtro inalterado) ... */
    const allowedExtensions = /jpeg|jpg|png|gif|webp/;
    const allowedMimeTypes = /image\/jpeg|image\/png|image\/gif|image\/webp/;
    const extname = allowedExtensions.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedMimeTypes.test(file.mimetype);
    if (mimetype && extname) { cb(null, true); }
    else { cb(new Error('Apenas ficheiros de imagem (JPEG, PNG, GIF, WEBP) são permitidos!'), false); }
};
const upload = multer({
    storage: storage,
    fileFilter: imageFileFilter,
    limits: { fileSize: 5 * 1024 * 1024 } // Limite de 5MB
});
const handleMulterError = (err, req, res, next) => { /* ... (código do handler inalterado) ... */
    if (err instanceof multer.MulterError) {
        console.warn('Erro do Multer:', err.message);
        if (err.code === 'LIMIT_FILE_SIZE') { return res.status(400).send('Erro no upload: O ficheiro excede o limite de 5MB.'); }
        return res.status(400).send(`Erro no upload: ${err.message}`);
    } else if (err) {
         console.warn('Erro no Upload (FileFilter?):', err.message);
         return res.status(400).send(`Erro no upload: ${err.message}`);
    }
    next();
};

/* =======================================
 * Secção 3: Configuração da Base de Dados PostgreSQL
 * ======================================= */
// Lê as variáveis de ambiente (definidas no Render ou no .env local)
const dbConfig = {
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_DATABASE,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT || 5432, // Porta padrão PostgreSQL
  // SSL é geralmente necessário para conexões externas como as do Render
  // Em produção no Render, a string de conexão interna pode não precisar,
  // mas para conexão externa (e talvez interna segura) é necessário.
  // 'no-verify' é menos seguro, mas comum para começar com hosts como Render/Heroku.
  // Considera usar certificados apropriados em produção séria.
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
};
const pool = new Pool(dbConfig); // Cria o pool de conexões PostgreSQL

/* =======================================
 * Secção 4: O Livro de Receitas (Rotas)
 * ======================================= */

// Middleware para tratamento de erros CSRF (colocado ANTES das rotas POST/PUT/DELETE)
app.use((err, req, res, next) => { /* ... (código do handler CSRF inalterado) ... */
  if (err.code === 'EBADCSRFTOKEN') {
    console.warn('Tentativa de CSRF bloqueada ou token inválido/expirado.');
    res.status(403).send('Token de segurança inválido ou expirado. Por favor, atualize a página e tente novamente.');
  } else { next(err); }
});
// Aplica handler de erro Multer ANTES das rotas de upload
app.post('/admin/salvar', handleMulterError);
app.post('/admin/salvar-edicao/:id', handleMulterError);

/* Configuração do Rate Limiter para Login */
const loginLimiter = rateLimit({ /* ... (código do limiter inalterado) ... */
    windowMs: 15 * 60 * 1000, max: 5, message: 'Demasiadas tentativas de login a partir deste IP. Por favor, tente novamente após 15 minutos.', standardHeaders: true, legacyHeaders: false,
});

/* O "Segurança" (Middleware de Autenticação) */
function checkAuth(req, res, next) { /* ... (código checkAuth inalterado) ... */
    console.log('SEGURANÇA: A verificar "cartão de acesso" (Sessão)...');
    if (req.session.userId) { console.log('SEGURANÇA: Acesso permitido.'); next(); }
    else { console.log('SEGURANÇA: Acesso negado. A redirecionar para /login.'); res.redirect('/login'); }
}

/** Rota da Página Inicial (/) - ADAPTADA PARA PG **/
app.get('/', async (req, res) => {
    console.log('Recebi um pedido para a página inicial!');
    try {
        // Usa placeholders $1, $2... para PostgreSQL (embora pool.query com ? funcione)
        const queryTodos = 'SELECT * FROM articles ORDER BY created_at DESC';
        const queryOpiniao = 'SELECT * FROM articles WHERE category = $1 ORDER BY created_at DESC LIMIT 5';
        const queryPolitica = 'SELECT * FROM articles WHERE category = $1 ORDER BY created_at DESC LIMIT 5';

        const [todosResult, opiniaoResult, politicaResult] = await Promise.all([
            pool.query(queryTodos),
            pool.query(queryOpiniao, ['Opinião']), // Passa valores como array
            pool.query(queryPolitica, ['Política'])
        ]);

        const todosArticles = todosResult.rows;
        const opiniaoArticles = opiniaoResult.rows;
        const politicaArticles = politicaResult.rows;

        console.log(`Sucesso! Encontrei:\n - ${todosArticles.length} artigos no total\n - ${opiniaoArticles.length} artigos de Opinião\n - ${politicaArticles.length} artigos de Política`);
        res.render('index', {
            articles: todosArticles,
            opiniaoArticles: opiniaoArticles,
            politicaArticles: politicaArticles,
            pageTitle: 'Início - Planalto Paranaense'
        });
    } catch (error) {
        console.error('ERRO GRAVE AO BUSCAR NOTÍCIAS PARA A HOMEPAGE:', error);
        res.status(500).send('Desculpe, a nossa cozinha está com problemas.');
    }
});

/** Rota Artigo Individual (/artigo/:id) - ADAPTADA PARA PG **/
app.get('/artigo/:id', async (req, res) => {
    const articleId = req.params.id;
    console.log(`Recebi um pedido para o artigo com ID: ${articleId}`);
    try {
        const articleResult = await pool.query('SELECT * FROM articles WHERE id = $1', [articleId]);

        if (articleResult.rows.length > 0) {
            const foundArticle = articleResult.rows[0];
            const mainId = foundArticle.id;
            const mainCategory = foundArticle.category;

            console.log(`A buscar até 3 sugestões para o artigo ID: ${mainId}, Categoria: ${mainCategory}`);
            let suggestions = [];
            let excludeIds = [mainId];

            const relatedResult = await pool.query(
                'SELECT * FROM articles WHERE category = $1 AND id != $2 ORDER BY RANDOM() LIMIT 1', // RANDOM() em PG
                [mainCategory, mainId]
            );
            if (relatedResult.rows.length > 0) {
                suggestions.push(relatedResult.rows[0]);
                excludeIds.push(relatedResult.rows[0].id);
                console.log(` -> Encontrado 1 relacionado (ID: ${relatedResult.rows[0].id})`);
            } else { console.log(" -> Nenhum artigo relacionado encontrado."); }

            const needed = 3 - suggestions.length;
            if (needed > 0) {
                console.log(` -> Buscando ${needed} artigos aleatórios...`);
                // Correção: Placeholders dinâmicos para NOT IN em PG
                const placeholders = excludeIds.map((_, i) => `$${i + 1}`).join(','); // $1, $2, ...
                const randomResult = await pool.query(
                    `SELECT * FROM articles WHERE id NOT IN (${placeholders}) ORDER BY RANDOM() LIMIT $${excludeIds.length + 1}`, // Último placeholder é o LIMIT
                    [...excludeIds, needed] // Passa todos os IDs e o 'needed' como valores
                );
                 if (randomResult.rows.length > 0) {
                    console.log(` -> Encontrados ${randomResult.rows.length} artigos aleatórios.`);
                    let addedCount = 0;
                    for (const article of randomResult.rows) {
                        if (suggestions.length < 3 && !excludeIds.includes(article.id)) {
                             suggestions.push(article);
                             excludeIds.push(article.id);
                             addedCount++;
                        }
                        if (suggestions.length >= 3) break;
                    }
                     console.log(` -> Adicionados ${addedCount} artigos aleatórios à lista.`);
                 } else { console.log(" -> Nenhum artigo aleatório encontrado."); }
            }
             console.log(`Total de sugestões finais: ${suggestions.length}`);

            res.render('artigo', {
                article: foundArticle,
                suggestions: suggestions,
                pageTitle: foundArticle.title
            });
        } else {
            res.status(404).send('Desculpe, este artigo não foi encontrado.');
        }
    } catch (error) {
        console.error('ERRO GRAVE AO BUSCAR ARTIGO INDIVIDUAL E SUGESTÕES:', error);
        res.status(500).send('Desculpe, a nossa cozinha está com problemas.');
    }
});


/** Rota Dashboard (/admin/dashboard) - ADAPTADA PARA PG **/
app.get('/admin/dashboard', checkAuth, async (req, res) => {
    console.log('Recebi um pedido para o Dashboard de Admin.');
    try {
        const result = await pool.query('SELECT * FROM articles ORDER BY created_at DESC');
        res.render('admin-dashboard', {
            articles: result.rows,
            pageTitle: 'Painel de Controlo'
        });
    } catch (error) {
        console.error('ERRO GRAVE AO BUSCAR ARTIGOS PARA O DASHBOARD:', error);
        res.status(500).send('Erro ao carregar o painel de controlo.');
    }
});

/** Rota Novo Artigo GET (/admin/novo) - Inalterada **/
app.get('/admin/novo', checkAuth, (req, res) => {
    console.log('Recebi um pedido para a página de criar novo artigo.');
    res.render('admin-novo', { pageTitle: 'Escrever Novo Artigo' });
});

/** Rota Login GET (/login) - Inalterada (aplica limiter) **/
app.get('/login', loginLimiter, (req, res) => {
    console.log('Recebi um pedido para a página de login.');
    res.render('login', { pageTitle: 'Login' });
});

/** Rota Login POST (/login) - ADAPTADA PARA PG **/
app.post('/login', loginLimiter, async (req, res) => {
    const { username, password } = req.body;
    console.log(`Recebi uma tentativa de login do utilizador: ${username}`);
    try {
        const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);

        if (result.rows.length === 0) {
            console.log('Falha de login: Utilizador não encontrado.');
            return res.redirect('/login');
        }
        const user = result.rows[0];
        const isPasswordCorrect = await bcrypt.compare(password, user.password);

        if (isPasswordCorrect) {
            console.log(`Login bem-sucedido para: ${user.username}`);
            req.session.userId = user.id;
            req.session.username = user.username;
            res.redirect('/admin/dashboard');
        } else {
            console.log('Falha de login: Senha incorreta.');
            res.redirect('/login');
        }
    } catch (error) {
        console.error('ERRO GRAVE AO PROCESSAR LOGIN:', error);
        res.status(500).send('Erro ao processar o login.');
    }
});

/** Rota Salvar Artigo (/admin/salvar) - ADAPTADA PARA PG **/
app.post('/admin/salvar', [ /* ... middlewares de validação ... */
    body('title').trim().notEmpty().withMessage('O título é obrigatório.').escape(),
    body('author').trim().escape(),
    body('category').notEmpty().withMessage('A categoria é obrigatória.'),
    body('content').trim().customSanitizer((value) => purify.sanitize(value, { USE_PROFILES: { html: true } }))
], checkAuth, upload.single('image'), async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        console.log("Erros de validação ao salvar novo artigo:", errors.array());
        return res.status(400).send('Erro de validação nos dados enviados.');
    }
    const { title, author, content, category } = req.body;
    const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;
    console.log('Recebi um POST para /admin/salvar (validação OK) com a imagem:', imageUrl);
    try {
        const sql = 'INSERT INTO articles (title, author, content, category, image_url) VALUES ($1, $2, $3, $4, $5)';
        const values = [title, author, content, category, imageUrl];
        await pool.query(sql, values);
        console.log('Artigo salvo com sucesso!');
        res.redirect('/admin/dashboard');
    } catch (error) {
        console.error('ERRO GRAVE AO SALVAR NOVO ARTIGO:', error);
        res.status(500).send('Erro ao tentar salvar o artigo.');
    }
});

/** Rota Apagar Artigo (/admin/apagar/:id) - ADAPTADA PARA PG **/
app.get('/admin/apagar/:id', checkAuth, async (req, res) => {
    const articleId = req.params.id;
    console.log(`Recebi um pedido para APAGAR o artigo ID: ${articleId}`);
    try {
        await pool.query('DELETE FROM articles WHERE id = $1', [articleId]);
        console.log('Artigo apagado com sucesso.');
        res.redirect('/admin/dashboard');
    } catch (error) {
        console.error('ERRO GRAVE AO APAGAR ARTIGO:', error);
        res.status(500).send('Erro ao tentar apagar o artigo.');
    }
});

/** Rota Editar Artigo GET (/admin/editar/:id) - ADAPTADA PARA PG **/
app.get('/admin/editar/:id', checkAuth, async (req, res) => {
    const articleId = req.params.id;
    console.log(`Recebi um pedido para EDITAR o artigo ID: ${articleId}`);
    try {
        const result = await pool.query('SELECT * FROM articles WHERE id = $1', [articleId]);
        if (result.rows.length > 0) {
            const articleToEdit = result.rows[0];
            res.render('admin-editar', {
                article: articleToEdit,
                pageTitle: `Editar: ${articleToEdit.title}`
            });
        } else {
            res.status(404).send('Artigo não encontrado para edição.');
        }
    } catch (error) {
        console.error('ERRO GRAVE AO BUSCAR ARTIGO PARA EDITAR:', error);
        res.status(500).send('Erro ao tentar carregar a página de edição.');
    }
});

/** Rota Salvar Edição (/admin/salvar-edicao/:id) - ADAPTADA PARA PG **/
app.post('/admin/salvar-edicao/:id', [ /* ... middlewares de validação ... */
    body('title').trim().notEmpty().withMessage('O título é obrigatório.').escape(),
    body('author').trim().escape(),
    body('category').notEmpty().withMessage('A categoria é obrigatória.'),
    body('content').trim().customSanitizer((value) => purify.sanitize(value, { USE_PROFILES: { html: true } }))
], checkAuth, upload.single('image'), async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        console.log("Erros de validação ao salvar edição:", errors.array());
        return res.status(400).send('Erro de validação nos dados enviados.');
    }
    console.log('--- EXECUTANDO A RECEITA DE SALVAR EDIÇÃO (VALIDAÇÃO OK) ---');
    const articleId = req.params.id;
    const { title, author, content, category, old_image_url } = req.body;
    let imageUrl = req.file ? `/uploads/${req.file.filename}` : old_image_url;
    console.log('VALIDAÇÃO OK. A tentar salvar no BD...');
    try {
        const sql = 'UPDATE articles SET title = $1, author = $2, content = $3, category = $4, image_url = $5 WHERE id = $6';
        const values = [title, author, content, category, imageUrl, articleId];
        console.log('Valores a serem enviados para o SQL:', values);
        await pool.query(sql, values);
        console.log('Artigo ATUALIZADO com sucesso!');
        res.redirect('/admin/dashboard');
    } catch (error) {
        console.error('ERRO GRAVE AO ATUALIZAR ARTIGO:', error);
        res.status(500).send('Erro ao tentar salvar a edição.');
    }
});

/** Rota Categoria (/categoria/:categoryName) - ADAPTADA PARA PG **/
app.get('/categoria/:categoryName', async (req, res) => {
    const categoryNameParam = decodeURIComponent(req.params.categoryName);
    // Correção: Se categoryNameParam for 'eleicoes-2026', usar diretamente
    let categoryName;
    if (categoryNameParam === 'eleicoes-2026') {
        categoryName = 'Eleições 2026'; // Usa o nome exato da lista
    } else {
        categoryName = categoryNameParam.charAt(0).toUpperCase() + categoryNameParam.slice(1);
    }
    console.log(`Recebi um pedido para a categoria: ${categoryName}`);
    try {
        const result = await pool.query(
            'SELECT * FROM articles WHERE category = $1 ORDER BY created_at DESC',
            [categoryName]
        );
        console.log(`Encontrei ${result.rows.length} artigos para a categoria ${categoryName}.`);
        res.render('category', {
            articles: result.rows,
            categoryName: categoryName,
            pageTitle: `Notícias de ${categoryName} - Planalto Paranaense`
        });
    } catch (error) {
        console.error('ERRO GRAVE AO BUSCAR ARTIGOS POR CATEGORIA:', error);
        res.status(500).send('Erro ao carregar a página da categoria.');
    }
});

/** Rota Todos Artigos (/todos-artigos) - ADAPTADA PARA PG **/
app.get('/todos-artigos', async (req, res) => {
    console.log(`Recebi um pedido para a página de Todos os Artigos.`);
    try {
        const result = await pool.query('SELECT * FROM articles ORDER BY created_at DESC');
        console.log(`Encontrei ${result.rows.length} artigos no total.`);
        res.render('todos-artigos', {
            articles: result.rows,
            pageTitle: 'Todos os Artigos - Planalto Paranaense'
        });
    } catch (error) {
        console.error('ERRO GRAVE AO BUSCAR TODOS OS ARTIGOS:', error);
        res.status(500).send('Erro ao carregar a página de artigos.');
    }
});

/** Rota Pesquisa (/pesquisa) - ADAPTADA PARA PG **/
app.get('/pesquisa', async (req, res) => {
    const searchTerm = req.query.q || '';
    console.log(`Recebi um pedido de pesquisa para o termo: "${searchTerm}"`);
    if (!searchTerm.trim()) {
        console.log("Termo de pesquisa vazio, redirecionando para a home.");
        return res.redirect('/');
    }
    try {
        // Usa ILIKE para busca case-insensitive no PostgreSQL
        const sql = `
            SELECT * FROM articles
            WHERE title ILIKE $1 OR content ILIKE $1
            ORDER BY created_at DESC
        `;
        const searchTermLike = `%${searchTerm}%`;
        const result = await pool.query(sql, [searchTermLike]); // Apenas um placeholder $1
        console.log(`Encontrados ${result.rows.length} artigos para o termo "${searchTerm}".`);
        res.render('pesquisa', {
            articles: result.rows,
            searchTerm: searchTerm,
            pageTitle: `Resultados para "${searchTerm}" - Planalto Paranaense`
        });
    } catch (error) {
        console.error('ERRO GRAVE AO REALIZAR PESQUISA:', error);
        res.status(500).send('Erro ao processar a sua pesquisa.');
    }
});


/** Rota Logout (/logout) - Inalterada **/
app.get('/logout', (req, res) => {
    console.log('Recebi um pedido de logout.');
    req.session.destroy(err => {
        if (err) { console.error('Erro ao fazer logout:', err); return res.send('Erro ao fazer logout.'); }
        console.log('Sessão destruída. A redirecionar para /');
        res.redirect('/');
    });
});

/* =======================================
 * Secção 5: Abrir o Restaurante
 * ======================================= */
app.listen(port, () => {
    console.log('==================================================');
    console.log(`Servidor do Jornal está no ar e a ouvir na porta ${port}`);
    console.log(`Acede ao teu site em: http://localhost:${port}`);
    console.log(`Ambiente: ${process.env.NODE_ENV || 'development'}`);
    console.log('==================================================');
});
