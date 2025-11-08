// index.js
const express = require("express");
const { ApolloServer, gql } = require("apollo-server-express");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const Course = require("./models/courses");
const Student = require("./models/student");

const users = [];
let nextUserId = 1;

const enrollments = {};

const JWT_SECRET = process.env.JWT_SECRET || "CHANGE_THIS_SECRET_FOR_PROD";

//  GraphQL schema

const typeDefs = gql`
  type User {
    id: ID!
    email: String!
  }
  type AuthPayload {
    token: String!
    user: User!
  }

  type Student {
    id: ID!
    name: String!
    email: String!
    age: Int!
    major: String
    courses: [Course]
    coursesCount: Int!
  }

  type Course {
    id: ID!
    title: String!
    code: String!
    credits: Int!
    instructor: String!
    students: [Student]
    studentsCount: Int!
  }

  input StudentInput {
    name: String!
    email: String!
    age: Int!
    major: String
  }
  input CourseInput {
    title: String!
    code: String!
    credits: Int!
    instructor: String!
  }

  input StudentUpdateInput {
    name: String
    email: String
    age: Int
    major: String
  }
  input CourseUpdateInput {
    title: String
    code: String
    credits: Int
    instructor: String
  }

  input ListOptions {
    limit: Int
    offset: Int
    sortBy: String
    sortOrder: String
  }
  input StudentFilter {
    major: String
    nameContains: String
    emailContains: String
    minAge: Int
    maxAge: Int
  }
  input CourseFilter {
    codePrefix: String
    titleContains: String
    instructor: String
    minCredits: Int
    maxCredits: Int
  }

  type Query {
    me: User
    getAllStudents(filter: StudentFilter, options: ListOptions): [Student!]!
    getStudent(id: ID!): Student
    getAllCourses(filter: CourseFilter, options: ListOptions): [Course!]!
    getCourse(id: ID!): Course
    searchStudentsByMajor(major: String!): [Student!]!
  }

  type Mutation {
    signup(email: String!, password: String!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!

    addStudent(input: StudentInput): Student!
    updateStudent(id: ID!, input: StudentUpdateInput!): Student!
    deleteStudent(id: ID!): Boolean!

    addCourse(input: CourseInput): Course!
    updateCourse(id: ID!, input: CourseUpdateInput!): Course!
    deleteCourse(id: ID!): Boolean!

    enrollStudent(studentId: ID!, courseId: ID!): Student!
    unenrollStudent(studentId: ID!, courseId: ID!): Student!
  }
`;

const isEmailLike = (s) => {
  if (!s || typeof s !== "string") return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
};

const ensureAuth = (context) => {
  if (!context.user) throw new Error("UNAUTHENTICATED");
};

const normalize = (s) => (s ? s.toLowerCase() : s);

//  Filtering / Sorting / Pagination

function applyStudentFilter(query, filter = {}) {
  if (filter.major) query.major = filter.major;
  if (filter.nameContains)
    query.name = { $regex: filter.nameContains, $options: "i" };
  if (filter.emailContains)
    query.email = { $regex: filter.emailContains, $options: "i" };
  if (filter.minAge || filter.maxAge) {
    query.age = {};
    if (filter.minAge != null) query.age.$gte = filter.minAge;
    if (filter.maxAge != null) query.age.$lte = filter.maxAge;
  }
}

function applyCourseFilter(query, filter = {}) {
  if (filter.codePrefix)
    query.code = { $regex: `^${filter.codePrefix}`, $options: "i" };
  if (filter.titleContains)
    query.title = { $regex: filter.titleContains, $options: "i" };
  if (filter.instructor) query.instructor = filter.instructor;
  if (filter.minCredits || filter.maxCredits) {
    query.credits = {};
    if (filter.minCredits != null) query.credits.$gte = filter.minCredits;
    if (filter.maxCredits != null) query.credits.$lte = filter.maxCredits;
  }
}

function applySortOptions(mongooseQuery, options = {}) {
  const allowedFields = [
    "name",
    "age",
    "title",
    "credits",
    "instructor",
    "email",
    "code",
  ];
  let sortBy = options.sortBy;
  if (!sortBy || !allowedFields.includes(sortBy)) return mongooseQuery; // ignore
  const order =
    options.sortOrder && options.sortOrder.toUpperCase() === "DESC" ? -1 : 1;
  const sortObj = {};
  sortObj[sortBy] = order;
  return mongooseQuery.sort(sortObj);
}

function applyPagination(mongooseQuery, options = {}) {
  const limitDefault = 10;
  const maxLimit = 50;
  const limit = Math.min(
    options.limit ? options.limit : limitDefault,
    maxLimit
  );
  const offset = options.offset ? options.offset : 0;
  return mongooseQuery.skip(offset).limit(limit);
}

//  Resolvers
const resolvers = {
  Query: {
    me: (_, __, context) => {
      if (!context.user) return null;
      return { id: context.user.id, email: context.user.email };
    },

    getAllStudents: async (_, { filter, options }) => {
      const q = {};
      applyStudentFilter(q, filter);
      let query = Student.find(q);
      query = applySortOptions(query, options || {});
      query = applyPagination(query, options || {});
      return await query.exec();
    },

    getStudent: async (_, { id }) => await Student.findById(id),

    getAllCourses: async (_, { filter, options }) => {
      const q = {};
      applyCourseFilter(q, filter);
      let query = Course.find(q);
      query = applySortOptions(query, options || {});
      query = applyPagination(query, options || {});
      return await query.exec();
    },

    getCourse: async (_, { id }) => await Course.findById(id),

    searchStudentsByMajor: async (_, { major }) =>
      await Student.find({ major }),
  },

  Mutation: {
    //  signup/login
    signup: async (_, { email, password }) => {
      const normalized = normalize(email);
      if (!isEmailLike(email)) throw new Error("Invalid email format.");
      if (password.length < 6)
        throw new Error("Password must be >= 6 characters.");
      if (users.some((u) => normalize(u.email) === normalized))
        throw new Error("Email already in use.");

      const passwordHash = await bcrypt.hash(password, 10);
      const newUser = { id: String(nextUserId++), email, passwordHash };
      users.push(newUser);

      const token = jwt.sign(
        { sub: newUser.id, email: newUser.email },
        JWT_SECRET,
        { expiresIn: "7d" }
      );
      return { token, user: { id: newUser.id, email: newUser.email } };
    },

    login: async (_, { email, password }) => {
      const user = users.find((u) => normalize(u.email) === normalize(email));
      if (!user) throw new Error("Invalid credentials.");
      const ok = await bcrypt.compare(password, user.passwordHash);
      if (!ok) throw new Error("Invalid credentials.");
      const token = jwt.sign({ sub: user.id, email: user.email }, JWT_SECRET, {
        expiresIn: "7d",
      });
      return { token, user: { id: user.id, email: user.email } };
    },

    // (CRUD)
    addStudent: async (_, { input }, context) => {
      ensureAuth(context);

      if (!isEmailLike(input.email)) throw new Error("Invalid email.");
      if (input.age < 16) throw new Error("Student age must be >= 16.");

      const existing = await Student.findOne({
        email: new RegExp(`^${input.email}$`, "i"),
      });
      if (existing) throw new Error("Email already exists.");

      const student = new Student(input);
      await student.save();
      enrollments[student._id.toString()] =
        enrollments[student._id.toString()] || [];
      return student;
    },

    updateStudent: async (_, { id, input }, context) => {
      ensureAuth(context);
      if (input.email && !isEmailLike(input.email))
        throw new Error("Invalid email.");
      if (input.age != null && input.age < 16)
        throw new Error("Student age must be >= 16.");

      if (input.email) {
        const exist = await Student.findOne({
          email: new RegExp(`^${input.email}$`, "i"),
          _id: { $ne: id },
        });
        if (exist) throw new Error("Email already exists.");
      }

      const updated = await Student.findByIdAndUpdate(id, input, { new: true });
      return updated;
    },

    deleteStudent: async (_, { id }, context) => {
      ensureAuth(context);
      const deleted = await Student.findByIdAndDelete(id);
      if (!deleted) return false;
      delete enrollments[id];
      await Course.updateMany({ students: id }, { $pull: { students: id } });
      return true;
    },

    addCourse: async (_, { input }, context) => {
      ensureAuth(context);
      if (!input.code) throw new Error("Course code required.");
      if (input.credits < 1 || input.credits > 6)
        throw new Error("Credits must be between 1 and 6.");

      const existing = await Course.findOne({
        code: new RegExp(`^${input.code}$`, "i"),
      });
      if (existing) throw new Error("Course code already exists.");

      const course = new Course(input);
      await course.save();
      return course;
    },

    updateCourse: async (_, { id, input }, context) => {
      ensureAuth(context);
      if (input.credits != null && (input.credits < 1 || input.credits > 6))
        throw new Error("Credits must be between 1 and 6.");
      if (input.code) {
        const exist = await Course.findOne({
          code: new RegExp(`^${input.code}$`, "i"),
          _id: { $ne: id },
        });
        if (exist) throw new Error("Course code already exists.");
      }
      const updated = await Course.findByIdAndUpdate(id, input, { new: true });
      return updated;
    },

    deleteCourse: async (_, { id }, context) => {
      ensureAuth(context);
      const deleted = await Course.findByIdAndDelete(id);
      if (!deleted) return false;

      for (const sid of Object.keys(enrollments)) {
        enrollments[sid] = enrollments[sid].filter((cid) => cid !== id);
      }

      await Student.updateMany({ courses: id }, { $pull: { courses: id } });
      return true;
    },

    enrollStudent: async (_, { studentId, courseId }, context) => {
      ensureAuth(context);
      const student = await Student.findById(studentId);
      const course = await Course.findById(courseId);
      if (!student || !course) throw new Error("Invalid IDs");

      enrollments[studentId] = enrollments[studentId] || [];

      if (!enrollments[studentId].includes(courseId)) {
        enrollments[studentId].push(courseId);
      }

      if (!student.courses.map(String).includes(String(courseId))) {
        student.courses.push(courseId);
        await student.save();
      }
      if (!course.students.map(String).includes(String(studentId))) {
        course.students.push(studentId);
        await course.save();
      }

      return await Student.findById(studentId);
    },

    unenrollStudent: async (_, { studentId, courseId }, context) => {
      ensureAuth(context);
      const student = await Student.findById(studentId);
      const course = await Course.findById(courseId);
      if (!student || !course) throw new Error("Invalid IDs");

      enrollments[studentId] = (enrollments[studentId] || []).filter(
        (c) => c !== courseId
      );

      if (student.courses.map(String).includes(String(courseId))) {
        student.courses = student.courses.filter(
          (c) => String(c) !== String(courseId)
        );
        await student.save();
      }
      if (course.students.map(String).includes(String(studentId))) {
        course.students = course.students.filter(
          (s) => String(s) !== String(studentId)
        );
        await course.save();
      }
      return await Student.findById(studentId);
    },
  },

  Student: {
    courses: async (parent) => {
      const sId = parent.id || parent._id?.toString();
      const courseIds = enrollments[sId] || parent.courses?.map(String) || [];

      return await Course.find({ _id: { $in: courseIds } });
    },
    coursesCount: (parent) => {
      const sId = parent.id || parent._id?.toString();
      return (enrollments[sId] || parent.courses || []).length;
    },
  },

  Course: {
    students: async (parent) => {
      const cId = parent.id || parent._id?.toString();

      const studentIds = Object.keys(enrollments).filter((sid) =>
        (enrollments[sid] || []).includes(cId)
      );

      if (studentIds.length === 0 && parent.students)
        return await Student.find({ _id: { $in: parent.students } });
      return await Student.find({ _id: { $in: studentIds } });
    },
    studentsCount: (parent) => {
      const cId = parent.id || parent._id?.toString();
      const studentIds = Object.keys(enrollments).filter((sid) =>
        (enrollments[sid] || []).includes(cId)
      );
      if (studentIds.length === 0 && parent.students)
        return parent.students.length;
      return studentIds.length;
    },
  },
};

//  server

const startServer = async () => {
  await mongoose.connect("mongodb://127.0.0.1:27017/graphql-lab", {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });
  console.log(" MongoDB Connected");

  const app = express();

  const server = new ApolloServer({
    typeDefs,
    resolvers,
    context: ({ req }) => {
      const auth = req.headers.authorization || "";
      if (auth.startsWith("Bearer ")) {
        const token = auth.slice(7);
        try {
          const payload = jwt.verify(token, JWT_SECRET);

          return { user: { id: payload.sub, email: payload.email } };
        } catch (e) {
          return { user: null };
        }
      }
      return { user: null };
    },
  });

  await server.start();
  server.applyMiddleware({ app, path: "/graphql" });

  app.listen(4000, () =>
    console.log("Server ready at http://localhost:4000/graphql")
  );
};

startServer();
