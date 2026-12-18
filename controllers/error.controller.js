import AppError from "../utility/appError.js";

const handleCastErrorDB = (err) => {
  const message = `Invalid ${err.path}: ${err.value}.`;
  return new AppError(message, 400);
};

const handleDuplicateFieldsDB = (err) => {
  // Modern MongoDB errors (MongoServerError) have keyPattern and keyValue
  if (err.keyPattern && err.keyValue) {
    const duplicateFields = Object.keys(err.keyPattern);
    const duplicateValues = duplicateFields.map(field => `${field}: ${err.keyValue[field]}`).join(', ');
    const message = `Duplicate field value: ${duplicateValues}. Please use another value!`;
    return new AppError(message, 400);
  }
  
  // Fallback for older error format (errmsg)
  if (err.errmsg) {
    const match = err.errmsg.match(/(["'])(\\?.)*?\1/);
    if (match && match[0]) {
      const value = match[0];
      const message = `Duplicate field value: ${value}. Please use another value!`;
      return new AppError(message, 400);
    }
  }
  
  // If we can't extract the value, provide a generic message
  const message = `Duplicate field value detected. Please use another value!`;
  return new AppError(message, 400);
};

const handleValidationErrorDB = (err) => {
  const list = err?.errors ? Object.values(err.errors) : [];
  const details = list.map((el) => el?.message).filter(Boolean);
  const message = details.length
    ? `Invalid input data. ${details.join(". ")}`
    : err?.message || "Invalid input data.";
  return new AppError(message, 400);
};

function safeErrorMessage(err) {
  const message = err?.message;
  if (typeof message === "string" && message.trim()) return message.trim();
  return "Something went very wrong!";
}

const handleJWTError = () =>
  new AppError("Invalid token. Please log in again!", 401);

const handleJWTExpiredError = () =>
  new AppError("Your token has expired! Please log in again.", 401);

const sendErrorProd = (err, req, res) => {
  const message = safeErrorMessage(err);
  const statusCode = Number(err.statusCode) >= 400 ? Number(err.statusCode) : 500;
  if (err.isOperational) {
    return res.status(statusCode).json({
      status: err.status || "error",
      message,
    });
  }
  console.error("ERROR 💥", message);
  console.error("Request:", req.method, req.originalUrl || req.url);
  console.error("Error name:", err.name);
  if (err.stack) console.error(err.stack);

  // Never attach the raw error. Mongoose errors are circular, and JSON.stringify
  // then throws — the client only sees "Unknown error" and the order qty stays put.
  return res.status(statusCode).json({
    status: "error",
    message,
  });
};

export default (err, req, res, next) => {
  err.statusCode = err.statusCode || 500;
  err.status = err.status || "error";

  let error = err;
  if (err.name === "CastError") error = handleCastErrorDB(err);
  else if (err.code === 11000) error = handleDuplicateFieldsDB(err);
  else if (err.name === "ValidationError") error = handleValidationErrorDB(err);
  else if (err.name === "JsonWebTokenError") error = handleJWTError();
  else if (err.name === "TokenExpiredError") error = handleJWTExpiredError();

  sendErrorProd(error, req, res);
};
