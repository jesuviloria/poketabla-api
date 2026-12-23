import multer from 'multer';

export function handleError(error, _req, res, _next) {
  if (error instanceof multer.MulterError) {
    return res.status(400).json({ error: 'No se pudo cargar el archivo. El límite es de 3 MB.' });
  }
  const status = error.status ?? 500;
  if (status === 409 && error.duplicateUpload === true) {
    return res.status(status).json({ error: error.message, duplicateUpload: true, previousUpload: error.previousUpload });
  }
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status >= 500 ? 'Ocurrió un error. Vuelve a intentarlo.' :
    error.type === 'entity.parse.failed' ? 'La solicitud no es válida.' : error.message });
}
