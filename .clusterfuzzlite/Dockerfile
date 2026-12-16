FROM gcr.io/oss-fuzz-base/base-builder-javascript@sha256:dfd9431329df988db60170548b2a7153a738d3f18d170fbf55253fa901bbb671
COPY . $SRC/stellar-gatecheck
WORKDIR $SRC/stellar-gatecheck
COPY .clusterfuzzlite/build.sh $SRC/build.sh
