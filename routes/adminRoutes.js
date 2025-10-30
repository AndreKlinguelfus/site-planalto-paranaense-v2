/* =======================================
 * Rotas de Administração (Protegidas)
 * ======================================= */
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');

// --- MUDANÇA: Importar o S3 para apagar ficheiros ---
const { S3Client, DeleteObjectCommand } = require('@aws-sdk/client-s3');

// (Configura o S3 igual ao index.js)
const s3 = new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

// Função auxiliar para apagar do S3
async function deleteS3Image(imageUrl) {
    if (!imageUrl) return;

    try {
        const bucketName = process.env.AWS_BUCKET_NAME;
        // Extrai a 'key' (nome do ficheiro) do URL completo
        const key = new URL(imageUrl).pathname.substring(1); 

        const command = new DeleteObjectCommand({
            Bucket: bucketName,
            Key: key,
        });

        await s3.send(command);
        console.log(`Imagem ${key} apagada com sucesso do S3.`);
    } catch (err) {
        console.warn(`Não foi possível apagar a imagem ${imageUrl} do S3:`, err.message);
    }
}
// --- Fim da Mudança ---

module.exports = (pool, upload, loginLimiter, checkAuth, validationTools) => {

    const { body, validationResult, purify } = validationTools;

    // ... (As tuas rotas /login e /logout não mudam) ...
    router.get('/login', loginLimiter, (req, res) => { /* ... */ });
    router.post('/login', loginLimiter, async (req, res, next) => { /* ... */ });
    router.get('/logout', (req, res, next) => { /* ... */ });

    // ... (As tuas rotas /admin/dashboard e /admin/novo (GET) não mudam) ...
    router.get('/admin/dashboard', checkAuth, async (req, res, next) => { /* ... */ });
    router.get('/admin/novo', checkAuth, (req, res) => { /* ... */ });

    /** Rota Salvar Artigo (/admin/salvar) **/
    router.post('/admin/salvar', 
        checkAuth, 
        upload.single('image'), 
        [ /* ... (validação) ... */ ], 
        async (req, res, next) => {
            // ... (validação) ...

            // --- MUDANÇA: Obter o URL do S3 ---
            // O multer-s3 coloca o URL completo em 'req.file.location'
            const imageUrl = req.file ? req.file.location : null;
            // --- Fim da Mudança ---

            console.log('Recebi um POST para /admin/salvar com a imagem:', imageUrl);

            try {
                const { title, author, content, category } = req.body;
                const sql = 'INSERT INTO articles (title, author, content, category, image_url) VALUES ($1, $2, $3, $4, $5)';
                const values = [title, author || 'Redação', content, category, imageUrl];
                await pool.query(sql, values);
                console.log('Artigo salvo com sucesso!');
                res.redirect('/admin/dashboard');
            } catch (error) {
                // Se der erro, apaga a imagem que foi enviada para o S3
                if (imageUrl) {
                    await deleteS3Image(imageUrl);
                }
                console.error('ERRO GRAVE AO SALVAR NOVO ARTIGO:', error);
                next(error); 
            }
        }
    );

    /** Rota Apagar Artigo (/admin/apagar/:id) - COM CORREÇÃO S3 **/
    router.get('/admin/apagar/:id', checkAuth, async (req, res, next) => {
        const articleId = req.params.id;
        console.log(`Recebi um pedido para APAGAR o artigo ID: ${articleId}`);

        let client;
        try {
            client = await pool.connect();
            await client.query('BEGIN');

            const selectResult = await client.query('SELECT image_url FROM articles WHERE id = $1', [articleId]);
            let imageUrl = null;
            if (selectResult.rows.length > 0) {
                imageUrl = selectResult.rows[0].image_url;
            }

            await client.query('DELETE FROM articles WHERE id = $1', [articleId]);
            console.log('Artigo apagado com sucesso da BD.');

            // --- MUDANÇA: Apagar do S3 em vez do disco ---
            if (imageUrl) {
                await deleteS3Image(imageUrl);
            }
            // --- Fim da Mudança ---

            await client.query('COMMIT');
            res.redirect('/admin/dashboard');

        } catch (error) { /* ... (o teu catch) ... */
        } finally { /* ... (o teu finally) ... */ }
    });

    /** Rota Editar Artigo GET (/admin/editar/:id) **/
    router.get('/admin/editar/:id', checkAuth, async (req, res, next) => { /* ... (sem mudanças) ... */ });

    /** Rota Salvar Edição (/admin/salvar-edicao/:id) **/
    router.post('/admin/salvar-edicao/:id',
        checkAuth,
        upload.single('image'), 
        [ /* ... (validação) ... */ ],
        async (req, res, next) => {
            // ... (validação) ...

            const articleId = req.params.id;
            const { title, author, content, category, old_image_url } = req.body;

            // --- MUDANÇA: Obter URL do S3 ---
            let imageUrl = req.file ? req.file.location : old_image_url;

            // Se uma nova imagem foi enviada, apaga a antiga do S3
            if (req.file && old_image_url) {
                await deleteS3Image(old_image_url);
            }
            // --- Fim da Mudança ---

            try {
                const sql = 'UPDATE articles SET title = $1, author = $2, content = $3, category = $4, image_url = $5 WHERE id = $6';
                const values = [title, author || 'Redação', content, category, imageUrl, articleId];

                await pool.query(sql, values);
                console.log('Artigo ATUALIZADO com sucesso!');
                res.redirect('/admin/dashboard');
            } catch (error) {
                // Se der erro, apaga a *nova* imagem que foi enviada
                if (req.file) {
                    await deleteS3Image(req.file.location);
                }
                console.error('ERRO GRAVE AO ATUALIZAR ARTIGO:', error);
                next(error);
            }
        }
    );

    return router;
};